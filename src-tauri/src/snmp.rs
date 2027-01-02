// Generic SNMP v1 / v2c client — the vendor-neutral network tier of the
// Printer status tool (printerMib.ts on the frontend).
//
// epsonprint.rs carries a one-varbind EPSON-CTRL GET; reading a laser MFP's
// trays, toner and alerts needs the standard Printer-MIB (RFC 3805) and Host
// Resources MIB (RFC 2790), which means several dozen OIDs per round trip
// and replies whose values come back in a dozen BER shapes. This module is
// that client: multi-varbind GET / GETNEXT, every value tag decoded, and a
// reply matched to its request by request-id so a stray datagram on UDP 161
// never passes for an answer.
//
// BER stays hand-rolled (tlv / int / oid / next_tlv live in epsonprint.rs's
// snmp module and are reused here) — the messages are small and fixed-shape.

use serde::Serialize;

use crate::epsonprint::snmp::{int, is_too_large, join_host_port, next_tlv, oid, tlv, RECV_BUF};

/// Wire version of a message: v1 (0) or v2c (1). v2c answers a missing OID
/// with a per-varbind NoSuchInstance; v1 drops the whole response with
/// error-status noSuchName — which is why table reads ask v2c first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Version {
    V1,
    V2c,
}

impl Version {
    fn code(self) -> u32 {
        match self {
            Version::V1 => 0,
            Version::V2c => 1,
        }
    }
}

/// One decoded SNMP value. Integers keep their signed width; the unsigned
/// counters are already widened so a Counter64 page count survives JSON.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SnmpValue {
    Integer(i64),
    OctetString(Vec<u8>),
    Null,
    Oid(Vec<u32>),
    IpAddress([u8; 4]),
    Counter32(u32),
    Gauge32(u32),
    TimeTicks(u32),
    Counter64(u64),
    Opaque(Vec<u8>),
    NoSuchObject,
    NoSuchInstance,
    EndOfMibView,
    /// A tag this client does not interpret, kept raw rather than dropped.
    Unknown(u8, Vec<u8>),
}

impl SnmpValue {
    /// Flat shape the frontend reads: a type word plus whichever of the
    /// three payloads the type carries.
    fn kind(&self) -> &'static str {
        match self {
            SnmpValue::Integer(_) => "integer",
            SnmpValue::OctetString(_) => "string",
            SnmpValue::Null => "null",
            SnmpValue::Oid(_) => "oid",
            SnmpValue::IpAddress(_) => "ip",
            SnmpValue::Counter32(_) => "counter32",
            SnmpValue::Gauge32(_) => "gauge32",
            SnmpValue::TimeTicks(_) => "timeticks",
            SnmpValue::Counter64(_) => "counter64",
            SnmpValue::Opaque(_) => "opaque",
            SnmpValue::NoSuchObject => "noSuchObject",
            SnmpValue::NoSuchInstance => "noSuchInstance",
            SnmpValue::EndOfMibView => "endOfMibView",
            SnmpValue::Unknown(..) => "unknown",
        }
    }
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// One varbind as the frontend sees it (camelCase over the bridge).
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnmpVarbind {
    /// Dotted OID of THIS varbind — for a GETNEXT the OID that answered,
    /// which is how a table walk learns the next row.
    pub oid: String,
    /// integer / string / oid / ip / counter32 / gauge32 / timeticks /
    /// counter64 / opaque / null / noSuchObject / noSuchInstance /
    /// endOfMibView / unknown.
    #[serde(rename = "type")]
    pub kind: &'static str,
    /// Integer-like values (integer, counters, gauge, ticks).
    pub value: Option<i64>,
    /// OCTET STRINGs decoded as UTF-8 (lossy), OIDs dotted, IPs dotted.
    pub text: Option<String>,
    /// Raw bytes of string / opaque values, hex-encoded — a display buffer
    /// in a non-UTF-8 locale or a BITS value (hrPrinterDetectedErrorState)
    /// survives this way.
    pub hex: Option<String>,
}

impl SnmpVarbind {
    fn from_parts(oid: &[u32], value: &SnmpValue) -> Self {
        let (num, text, hex) = match value {
            SnmpValue::Integer(v) => (Some(*v), None, None),
            SnmpValue::Counter32(v) => (Some(i64::from(*v)), None, None),
            SnmpValue::Gauge32(v) => (Some(i64::from(*v)), None, None),
            SnmpValue::TimeTicks(v) => (Some(i64::from(*v)), None, None),
            SnmpValue::Counter64(v) => (Some(*v as i64), None, None),
            SnmpValue::OctetString(b) | SnmpValue::Opaque(b) | SnmpValue::Unknown(_, b) => {
                (None, Some(String::from_utf8_lossy(b).into_owned()), Some(hex_of(b)))
            }
            SnmpValue::Oid(arcs) => (None, Some(oid_to_string(arcs)), None),
            SnmpValue::IpAddress(a) => (
                None,
                Some(format!("{}.{}.{}.{}", a[0], a[1], a[2], a[3])),
                None,
            ),
            SnmpValue::Null
            | SnmpValue::NoSuchObject
            | SnmpValue::NoSuchInstance
            | SnmpValue::EndOfMibView => (None, None, None),
        };
        SnmpVarbind { oid: oid_to_string(oid), kind: value.kind(), value: num, text, hex }
    }

    /// True for the "this agent has no such object" exceptions (v2c).
    #[cfg(test)]
    pub fn is_missing(&self) -> bool {
        matches!(self.kind, "noSuchObject" | "noSuchInstance" | "endOfMibView")
    }
}

/* ------------------------------------------------------------------ *
 * OID helpers
 */

pub fn oid_to_string(arcs: &[u32]) -> String {
    arcs.iter().map(u32::to_string).collect::<Vec<_>>().join(".")
}

/// Dotted OID → arcs. Empty or non-numeric input is None; a leading "." is
/// tolerated.
pub fn oid_from_str(s: &str) -> Option<Vec<u32>> {
    let s = s.trim().trim_start_matches('.');
    if s.is_empty() {
        return None;
    }
    s.split('.').map(|part| part.parse::<u32>().ok()).collect()
}

/* ------------------------------------------------------------------ *
 * Encoding
 */

const TAG_INTEGER: u8 = 0x02;
const TAG_OCTET_STRING: u8 = 0x04;
const TAG_NULL: u8 = 0x05;
const TAG_OID: u8 = 0x06;
/// GetRequest / GetNextRequest / GetResponse PDU tags.
const PDU_GET: u8 = 0xa0;
const PDU_GETNEXT: u8 = 0xa1;
const PDU_RESPONSE: u8 = 0xa2;

/// Encode a GetRequest (or GetNextRequest) carrying every OID in `oids`.
/// The request-id is the caller's so the reply can be matched to it.
pub fn encode_request(oids: &[Vec<u32>], community: &str, request_id: i64, version: Version, next: bool) -> Vec<u8> {
    let mut varbinds = Vec::new();
    for o in oids {
        varbinds.extend(tlv(0x30, &[oid(o), tlv(TAG_NULL, &[])].concat()));
    }
    let varbind_list = tlv(0x30, &varbinds);
    let pdu = tlv(
        if next { PDU_GETNEXT } else { PDU_GET },
        &[int(request_id as u32), int(0), int(0), varbind_list].concat(),
    );
    tlv(0x30, &[int(version.code()), tlv(TAG_OCTET_STRING, community.as_bytes()), pdu].concat())
}

/* ------------------------------------------------------------------ *
 * Decoding
 */

/// One child TLV at the start of `buf` as (content, rest).
fn child<'a>(buf: &'a [u8], tag: u8, what: &str) -> Result<(&'a [u8], &'a [u8]), String> {
    let (found, range, rest) =
        next_tlv(buf).ok_or_else(|| format!("malformed SNMP reply: truncated at {what}"))?;
    if found != tag {
        return Err(format!("malformed SNMP reply: expected {what} (tag {tag:#04x}), found {found:#04x}"));
    }
    Ok((&buf[range], rest))
}

/// Big-endian two's-complement INTEGER content.
pub fn decode_int(content: &[u8]) -> i64 {
    let mut v: i64 = if content.first().map_or(false, |b| b & 0x80 != 0) { -1 } else { 0 };
    for &b in content {
        v = (v << 8) | i64::from(b);
    }
    v
}

/// Big-endian unsigned content (counters, gauges, ticks); longer than 8
/// bytes keeps its low 8 bytes.
pub fn decode_uint(content: &[u8]) -> u64 {
    let mut v: u64 = 0;
    for &b in content.iter().rev().take(8).rev() {
        v = (v << 8) | u64::from(b);
    }
    v
}

/// OID content bytes (first subidentifier = 40·a + b) → arcs.
pub fn decode_oid(content: &[u8]) -> Vec<u32> {
    if content.is_empty() {
        return Vec::new();
    }
    let first = u32::from(content[0]);
    let (a, b) = if first < 40 {
        (0, first)
    } else if first < 80 {
        (1, first - 40)
    } else {
        (2, first - 80)
    };
    let mut arcs = vec![a, b];
    let mut current: u32 = 0;
    for &byte in &content[1..] {
        current = (current << 7) | u32::from(byte & 0x7f);
        if byte & 0x80 == 0 {
            arcs.push(current);
            current = 0;
        }
    }
    arcs
}

/// Decode one value (tag, content) into an SnmpValue.
pub fn decode_value(tag: u8, content: &[u8]) -> SnmpValue {
    match tag {
        TAG_INTEGER => SnmpValue::Integer(decode_int(content)),
        TAG_OCTET_STRING => SnmpValue::OctetString(content.to_vec()),
        TAG_NULL => SnmpValue::Null,
        TAG_OID => SnmpValue::Oid(decode_oid(content)),
        0x40 => {
            let octet = |i: usize| content.get(i).copied().unwrap_or(0);
            SnmpValue::IpAddress([octet(0), octet(1), octet(2), octet(3)])
        }
        0x41 => SnmpValue::Counter32(decode_uint(content) as u32),
        0x42 => SnmpValue::Gauge32(decode_uint(content) as u32),
        0x43 => SnmpValue::TimeTicks(decode_uint(content) as u32),
        0x44 => SnmpValue::Opaque(content.to_vec()),
        0x46 => SnmpValue::Counter64(decode_uint(content)),
        0x80 => SnmpValue::NoSuchObject,
        0x81 => SnmpValue::NoSuchInstance,
        0x82 => SnmpValue::EndOfMibView,
        other => SnmpValue::Unknown(other, content.to_vec()),
    }
}

/// Parse a GetResponse: message → PDU → varbind list → varbinds. The
/// request-id must match; a non-zero error-status is an Err naming it.
pub fn parse_response(buf: &[u8], request_id: i64) -> Result<Vec<SnmpVarbind>, String> {
    let (message, _) = child(buf, 0x30, "message SEQUENCE")?;
    let (_, message) = child(message, TAG_INTEGER, "version INTEGER")?;
    let (_, message) = child(message, TAG_OCTET_STRING, "community OCTET STRING")?;
    let (pdu, _) = child(message, PDU_RESPONSE, "GetResponse PDU")?;
    let (id_raw, pdu) = child(pdu, TAG_INTEGER, "request-id INTEGER")?;
    let id = decode_int(id_raw);
    if id != request_id {
        return Err(format!("{WRONG_REQUEST}: reply for request {id}"));
    }
    let (error_raw, pdu) = child(pdu, TAG_INTEGER, "error-status INTEGER")?;
    let (index_raw, pdu) = child(pdu, TAG_INTEGER, "error-index INTEGER")?;
    let (list, _) = child(pdu, 0x30, "varbind list SEQUENCE")?;
    let error_status = decode_int(error_raw);
    if error_status != 0 {
        let what = match error_status {
            1 => "tooBig",
            2 => "noSuchName",
            3 => "badValue",
            4 => "readOnly",
            5 => "genErr",
            _ => "unknown",
        };
        // v1 names the first missing varbind (1-based) — the caller drops it.
        return Err(format!("SNMP error-status {error_status} ({what}) at varbind {}", decode_int(index_raw) + 1));
    }
    let mut out = Vec::new();
    let mut rest = list;
    while !rest.is_empty() {
        let (varbind, after) = child(rest, 0x30, "varbind SEQUENCE")?;
        let (oid_raw, after_oid) = child(varbind, TAG_OID, "varbind OID")?;
        let (tag, range, _) =
            next_tlv(after_oid).ok_or_else(|| "malformed SNMP reply: varbind carries no value".to_string())?;
        out.push(SnmpVarbind::from_parts(&decode_oid(oid_raw), &decode_value(tag, &after_oid[range])));
        rest = after;
    }
    Ok(out)
}

/// Prefix of the Err a reply with another request-id produces — a datagram
/// that is not the answer (another manager's traffic, a trap).
const WRONG_REQUEST: &str = "wrong-request";

/* ------------------------------------------------------------------ *
 * One UDP round trip
 */

/// One GET / GETNEXT over UDP: v1 or v2c, several OIDs at once, reply
/// matched by request-id. Err on timeout, an unusable address, a malformed
/// reply or a non-zero error-status — the caller decides whether to retry
/// the other version. An IPv6 destination binds a v6 socket so link-local
/// WSD addresses (fe80::…%scope) work.
pub fn transact(
    host: &str,
    port: u16,
    community: &str,
    oids: &[Vec<u32>],
    timeout_ms: u64,
    version: Version,
    next: bool,
    request_id: i64,
) -> Result<Vec<SnmpVarbind>, String> {
    use std::io::ErrorKind;
    use std::net::UdpSocket;
    use std::time::{Duration, Instant};

    let message = encode_request(oids, community, request_id, version, next);
    let addr = join_host_port(host, port);
    let socket = UdpSocket::bind(if host.contains(':') { "[::]:0" } else { "0.0.0.0:0" })
        .map_err(|e| format!("UDP bind failed: {e}"))?;
    socket
        .send_to(&message, &addr)
        .map_err(|e| format!("send to {addr} failed: {e} — is the host an address, or a name that resolves?"))?;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(100));
    let mut buf = vec![0u8; RECV_BUF];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(format!("no SNMP answer from {addr} — check the IP and that SNMP (UDP {port}) is enabled"));
        }
        socket
            .set_read_timeout(Some(remaining.min(Duration::from_millis(500))))
            .map_err(|e| format!("UDP timeout setup failed: {e}"))?;
        let (n, _) = match socket.recv_from(&mut buf) {
            Ok(x) => x,
            Err(e) if e.kind() == ErrorKind::WouldBlock || e.kind() == ErrorKind::TimedOut => continue,
            Err(e) if is_too_large(&e) => {
                return Err(format!("SNMP reply from {addr} exceeded the {RECV_BUF}-byte receive buffer"))
            }
            Err(e) => return Err(format!("no SNMP answer from {addr} ({e})")),
        };
        return match parse_response(&buf[..n], request_id) {
            Ok(v) => Ok(v),
            // Not our reply: keep waiting for the real one.
            Err(e) if e.starts_with(WRONG_REQUEST) => continue,
            Err(e) => Err(e),
        };
    }
}

/// One SNMP GET (or GETNEXT) over the bridge. OIDs travel dotted; a
/// non-numeric OID is refused up front rather than sent. `version` picks
/// "1" / "2c" (default 2c); the request-id defaults to the clock's low bits
/// so two reads in a row never share one.
#[tauri::command]
pub async fn snmp_get(
    host: String,
    oids: Vec<String>,
    community: Option<String>,
    port: Option<u16>,
    timeout_ms: Option<u64>,
    version: Option<String>,
    next: Option<bool>,
    request_id: Option<i64>,
) -> Result<Vec<SnmpVarbind>, String> {
    let parsed: Vec<Vec<u32>> = oids.iter().map(|o| oid_from_str(o).ok_or_else(|| format!("not an OID: {o:?}"))).collect::<Result<_, String>>()?;
    if parsed.is_empty() {
        return Ok(Vec::new());
    }
    let version = match version.as_deref() {
        Some("1") => Version::V1,
        _ => Version::V2c,
    };
    let host = host.trim().to_string();
    if host.is_empty() {
        return Err("no printer address — set the IP address first".into());
    }
    let request_id = request_id.unwrap_or_else(|| (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(1) & 0x7fff_ffff) | 0x100);
    tauri::async_runtime::spawn_blocking(move || {
        transact(&host, port.unwrap_or(161), community.as_deref().unwrap_or("public"), &parsed, timeout_ms.unwrap_or(1500), version, next.unwrap_or(false), request_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arcs(s: &str) -> Vec<u32> {
        oid_from_str(s).unwrap()
    }

    /// Two OIDs in one v2c GET: the varbind list carries both, each a
    /// SEQUENCE{ OID, NULL }, and the version INTEGER is 1.
    #[test]
    fn encodes_a_two_varbind_v2c_get() {
        let msg = encode_request(&[arcs("1.3.6.1.2.1.1.1.0"), arcs("1.3.6.1.2.1.1.5.0")], "public", 7, Version::V2c, false);
        // message SEQUENCE → version → community → PDU
        let (m, _) = child(&msg, 0x30, "message").unwrap();
        let (v, m) = child(m, TAG_INTEGER, "version").unwrap();
        assert_eq!(decode_int(v), 1, "v2c is version 1 on the wire");
        let (c, m) = child(m, TAG_OCTET_STRING, "community").unwrap();
        assert_eq!(c, b"public");
        let (pdu, _) = child(m, PDU_GET, "pdu").unwrap();
        let (id, pdu) = child(pdu, TAG_INTEGER, "id").unwrap();
        assert_eq!(decode_int(id), 7);
        let (_, pdu) = child(pdu, TAG_INTEGER, "err").unwrap();
        let (_, pdu) = child(pdu, TAG_INTEGER, "idx").unwrap();
        let (list, _) = child(pdu, 0x30, "list").unwrap();
        let (vb1, list) = child(list, 0x30, "vb1").unwrap();
        let (o1, after) = child(vb1, TAG_OID, "oid1").unwrap();
        assert_eq!(decode_oid(o1), arcs("1.3.6.1.2.1.1.1.0"));
        assert_eq!(after, &[0x05, 0x00], "GET value is NULL");
        let (vb2, list) = child(list, 0x30, "vb2").unwrap();
        let (o2, _) = child(vb2, TAG_OID, "oid2").unwrap();
        assert_eq!(decode_oid(o2), arcs("1.3.6.1.2.1.1.5.0"));
        assert!(list.is_empty(), "exactly two varbinds");
        // GETNEXT differs only in the PDU tag; v1 in the version integer.
        let next_msg = encode_request(&[arcs("1.3.6.1.2.1.1.1.0")], "public", 7, Version::V2c, true);
        let (m, _) = child(&next_msg, 0x30, "message").unwrap();
        let (_, m) = child(m, TAG_INTEGER, "version").unwrap();
        let (_, m) = child(m, TAG_OCTET_STRING, "community").unwrap();
        assert_eq!(next_tlv(m).unwrap().0, PDU_GETNEXT);
        let v1 = encode_request(&[arcs("1.3.6.1.2.1.1.1.0")], "public", 7, Version::V1, false);
        let (m, _) = child(&v1, 0x30, "message").unwrap();
        let (v, _) = child(m, TAG_INTEGER, "version").unwrap();
        assert_eq!(decode_int(v), 0, "v1 is version 0 on the wire");
    }

    /// Build a GetResponse out of (oid, tag, content) triples.
    fn response(request_id: i64, error_status: i64, items: &[(&str, u8, &[u8])]) -> Vec<u8> {
        let mut varbinds = Vec::new();
        for (o, tag, content) in items {
            varbinds.extend(tlv(0x30, &[oid(&arcs(o)), tlv(*tag, content)].concat()));
        }
        let pdu = tlv(PDU_RESPONSE, &[int(request_id as u32), int(error_status as u32), int(0), tlv(0x30, &varbinds)].concat());
        tlv(0x30, &[int(1), tlv(TAG_OCTET_STRING, b"public"), pdu].concat())
    }

    /// Every value type a Printer-MIB read meets decodes to the right
    /// shape, and the varbind carries its own OID.
    #[test]
    fn decodes_every_value_type() {
        let sysobj = oid(&arcs("1.3.6.1.4.1.18334.2"));
        let buf = response(42, 0, &[
            ("1.3.6.1.2.1.43.11.1.1.9.1.1", 0x02, &[0x46]),                         // Integer 70
            ("1.3.6.1.2.1.43.11.1.1.6.1.1", 0x04, b"Toner Cartridge Cyan"),         // OCTET STRING
            ("1.3.6.1.2.1.43.5.1.1.2.1", 0x04, b"654321AB"),                        // serial
            ("1.3.6.1.2.1.1.2.0", 0x06, &sysobj[2..]),                               // sysObjectID of a bizhub
            ("1.3.6.1.2.1.1.4.0", 0x40, &[192, 168, 1, 7]),                          // IpAddress
            ("1.3.6.1.2.1.43.10.2.1.4.1.1", 0x41, &[0x00, 0x01, 0x86, 0xa0]),        // Counter32 100000
            ("1.3.6.1.2.1.43.9.2.1.5.1.1", 0x42, &[0x00, 0x00, 0x02, 0x00]),        // Gauge32 512
            ("1.3.6.1.2.1.1.3.0", 0x43, &[0x01, 0x00, 0x00, 0x00]),                  // TimeTicks
            ("1.3.6.1.2.1.43.10.2.1.4.1.1", 0x46, &[0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]), // Counter64
            ("1.3.6.1.2.1.99.1.1", 0x81, &[]),                                        // noSuchInstance
            ("1.3.6.1.2.1.99.1.2", 0x80, &[]),                                        // noSuchObject
            ("1.3.6.1.2.1.99.1.3", 0x82, &[]),                                        // endOfMibView
            ("1.3.6.1.2.1.99.1.4", 0x7f, b"odd"),                                     // unknown tag
        ]);
        let v = parse_response(&buf, 42).unwrap();
        assert_eq!(v.len(), 13);
        assert_eq!(v[0].oid, "1.3.6.1.2.1.43.11.1.1.9.1.1");
        assert_eq!((v[0].kind, v[0].value), ("integer", Some(70)));
        assert_eq!((v[1].kind, v[1].text.as_deref(), v[1].hex.as_deref()), ("string", Some("Toner Cartridge Cyan"), Some("546f6e657220436172747269646765204379616e")));
        assert_eq!(v[3].text.as_deref(), Some("1.3.6.1.4.1.18334.2"));
        assert_eq!(v[4].text.as_deref(), Some("192.168.1.7"));
        assert_eq!((v[5].kind, v[5].value), ("counter32", Some(100_000)));
        assert_eq!((v[6].kind, v[6].value), ("gauge32", Some(512)));
        assert_eq!((v[7].kind, v[7].value), ("timeticks", Some(16_777_216)));
        assert_eq!((v[8].kind, v[8].value), ("counter64", Some(4_294_967_296)));
        assert_eq!((v[9].kind, v[9].is_missing()), ("noSuchInstance", true));
        assert_eq!(v[10].kind, "noSuchObject");
        assert_eq!(v[11].kind, "endOfMibView");
        assert_eq!((v[12].kind, v[12].text.as_deref()), ("unknown", Some("odd")));
    }

    /// A negative integer (prtInputCurrentLevel -2 = unknown) keeps its sign.
    #[test]
    fn decodes_negative_integers() {
        let buf = response(1, 0, &[("1.3.6.1.2.1.43.8.2.1.10.1.1", 0x02, &[0xfe]), ("1.3.6.1.2.1.43.8.2.1.10.1.2", 0x02, &[0xff, 0xfd])]);
        let v = parse_response(&buf, 1).unwrap();
        assert_eq!(v[0].value, Some(-2));
        assert_eq!(v[1].value, Some(-3));
    }

    /// A reply for another request-id is refused with the marker the
    /// transact loop keys on; a v1 noSuchName names the missing varbind.
    #[test]
    fn refuses_other_requests_and_reports_error_status() {
        let buf = response(5, 0, &[("1.3.6.1.2.1.1.1.0", 0x04, b"x")]);
        assert!(parse_response(&buf, 5).is_ok());
        let err = parse_response(&buf, 6).unwrap_err();
        assert!(err.starts_with(WRONG_REQUEST), "{err}");
        let err = parse_response(&response(6, 2, &[("1.3.6.1.2.1.1.1.0", 0x04, b"x")]), 6).unwrap_err();
        assert!(err.contains("(noSuchName)"), "{err}");
        assert!(err.contains("varbind 1"), "{err}");
        let err = parse_response(&response(6, 1, &[]), 6).unwrap_err();
        assert!(err.contains("tooBig"), "{err}");
    }

    /// Every prefix of a valid reply is truncated, and the well-formed
    /// request is not a reply: Err, never a panic.
    #[test]
    fn rejects_malformed_input() {
        let good = response(3, 0, &[("1.3.6.1.2.1.1.1.0", 0x04, b"ok")]);
        for cut in 0..good.len() {
            assert!(parse_response(&good[..cut], 3).is_err(), "prefix {cut} parsed");
        }
        let request = encode_request(&[arcs("1.3.6.1.2.1.1.1.0")], "public", 3, Version::V1, false);
        assert!(parse_response(&request, 3).is_err());
        for bad in [&[][..], &[0x30][..], &[0x30, 0x82, 0xff, 0xff, 0x02, 0x01, 0x00][..], b"public"] {
            assert!(parse_response(bad, 3).is_err(), "{bad:?} parsed");
        }
        // A varbind without a value TLV.
        let list = tlv(0x30, &tlv(0x30, &oid(&arcs("1.3.6.1.2.1.1.1.0"))));
        let pdu = tlv(PDU_RESPONSE, &[int(3), int(0), int(0), list].concat());
        let msg = tlv(0x30, &[int(0), tlv(TAG_OCTET_STRING, b"public"), pdu].concat());
        assert!(parse_response(&msg, 3).is_err());
    }

    /// OID strings round-trip, with the 1248 / 18334 arcs splitting into
    /// continuation bytes on the wire.
    #[test]
    fn oid_strings_round_trip() {
        for s in ["1.3.6.1.2.1.43.8.2.1.10.1.1", "1.3.6.1.4.1.18334.1.1.1.2.1.210.2.1", ".1.3.6.1.4.1.1248.1.2.2.44.1.1.2.1"] {
            let a = oid_from_str(s).unwrap();
            assert_eq!(oid_to_string(&decode_oid(&oid(&a)[2..])), s.trim_start_matches('.'));
        }
        assert_eq!(oid_from_str(""), None);
        assert_eq!(oid_from_str("1.3.x"), None);
        assert_eq!(decode_oid(&[]), Vec::<u32>::new());
    }

    /// End-to-end over loopback UDP: a one-shot responder checks the wire
    /// bytes of a two-OID v2c GET and answers; `transact` returns both
    /// varbinds in order. A first datagram with the wrong request-id is
    /// skipped, not returned.
    #[test]
    fn transact_loopback_round_trip_skipping_foreign_datagrams() {
        use std::net::UdpSocket;
        use std::sync::mpsc;
        use std::thread;

        let wanted = [arcs("1.3.6.1.2.1.43.11.1.1.9.1.1"), arcs("1.3.6.1.2.1.43.11.1.1.9.1.2")];
        let responder = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = responder.local_addr().unwrap().port();
        let (tx, rx) = mpsc::channel();
        let worker = thread::spawn(move || {
            let mut buf = vec![0u8; 2048];
            let (n, peer) = responder.recv_from(&mut buf).unwrap();
            tx.send(buf[..n].to_vec()).unwrap();
            responder.send_to(&response(99, 0, &[("1.3.6.1.2.1.1.1.0", 0x04, b"not yours")]), peer).unwrap();
            responder.send_to(&response(11, 0, &[("1.3.6.1.2.1.43.11.1.1.9.1.1", 0x02, &[70]), ("1.3.6.1.2.1.43.11.1.1.9.1.2", 0x81, &[])]), peer).unwrap();
        });
        let got = transact("127.0.0.1", port, "public", &wanted, 2000, Version::V2c, false, 11).unwrap();
        let seen = rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
        assert_eq!(seen, encode_request(&wanted, "public", 11, Version::V2c, false), "wire bytes of the GET changed");
        assert_eq!(got.len(), 2);
        assert_eq!((got[0].value, got[1].kind), (Some(70), "noSuchInstance"));
        worker.join().unwrap();
    }

    /// Silence is a clear Err, never a hang.
    #[test]
    fn transact_times_out_cleanly() {
        let sink = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = sink.local_addr().unwrap().port();
        let err = transact("127.0.0.1", port, "public", &[arcs("1.3.6.1.2.1.1.1.0")], 200, Version::V1, false, 1).unwrap_err();
        assert!(err.contains("no SNMP answer"), "{err}");
    }
}

/// Live check against a real printer: `cargo test live_snmp -- --ignored
/// --nocapture` with `AW_SNMP_HOST` set to an address SNMP answers on.
/// Prints what the device says so a column layout can be confirmed.
#[cfg(test)]
mod live {
    #[test]
    #[ignore]
    fn live_snmp_against_a_printer() {
        let host = match std::env::var("AW_SNMP_HOST") {
            Ok(h) => h,
            Err(_) => {
                eprintln!("AW_SNMP_HOST not set — skipping");
                return;
            }
        };
        let oids: Vec<Vec<u32>> = [
            "1.3.6.1.2.1.1.1.0", "1.3.6.1.2.1.1.2.0", "1.3.6.1.2.1.1.5.0",
            "1.3.6.1.2.1.25.3.2.1.3.1", "1.3.6.1.2.1.25.3.5.1.1.1", "1.3.6.1.2.1.25.3.5.1.2.1",
            "1.3.6.1.2.1.43.5.1.1.2.1", "1.3.6.1.2.1.43.5.1.1.8.1",
            "1.3.6.1.2.1.43.11.1.1.3.1.1", "1.3.6.1.2.1.43.11.1.1.4.1.1", "1.3.6.1.2.1.43.11.1.1.5.1.1", "1.3.6.1.2.1.43.11.1.1.6.1.1", "1.3.6.1.2.1.43.11.1.1.7.1.1", "1.3.6.1.2.1.43.11.1.1.8.1.1", "1.3.6.1.2.1.43.11.1.1.9.1.1",
            "1.3.6.1.2.1.43.8.2.1.2.1.1", "1.3.6.1.2.1.43.8.2.1.3.1.1", "1.3.6.1.2.1.43.8.2.1.4.1.1", "1.3.6.1.2.1.43.8.2.1.9.1.1", "1.3.6.1.2.1.43.8.2.1.10.1.1", "1.3.6.1.2.1.43.8.2.1.11.1.1", "1.3.6.1.2.1.43.8.2.1.12.1.1", "1.3.6.1.2.1.43.8.2.1.13.1.1", "1.3.6.1.2.1.43.8.2.1.18.1.1",
            "1.3.6.1.2.1.43.16.5.1.2.1.1", "1.3.6.1.2.1.43.3.1.1.2.1.1", "1.3.6.1.2.1.43.3.1.1.7.1.1", "1.3.6.1.2.1.43.3.1.1.8.1.1",
            "1.3.6.1.2.1.43.10.2.1.4.1.1",
        ]
        .iter()
        .map(|o| super::oid_from_str(o).unwrap())
        .collect();
        let t0 = std::time::Instant::now();
        let v = super::transact(&host, 161, "public", &oids, 2500, super::Version::V2c, false, 77).expect("v2c answer");
        eprintln!("v2c: {} varbinds in {} ms", v.len(), t0.elapsed().as_millis());
        for b in &v {
            eprintln!("  {} [{}] value={:?} text={:?}", b.oid, b.kind, b.value, b.text);
        }
    }
}
