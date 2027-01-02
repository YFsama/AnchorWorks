// IPP Get-Printer-Attributes over a plain TCP socket — the second network
// tier of the Printer status tool, for the printers SNMP cannot reach.
//
// SNMP is the classic printer protocol, but plenty of consumer and office
// devices ship with it switched off (Epson home / photo printers) while
// every AirPrint-capable printer answers IPP on TCP 631: printer state and
// state reasons, marker (ink / toner) names and levels, ready media per
// tray, the IEEE-1284 device ID and alert texts. That is the vendor-neutral
// tier: one request, any brand, no driver.
//
// The webview cannot send it itself (no CORS on a printer), so this module
// is a minimal HTTP/1.1 POST + IPP/1.1 encoder/decoder on std::net. Values
// are flattened to JSON: integers and enums as numbers, everything textual
// as strings, collections as `name.member` entries.

use serde::Serialize;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

/// Path candidates, in the order they are tried. `/ipp/print` is the
/// common one; some agents serve `/ipp` or the root.
pub const IPP_PATHS: [&str; 3] = ["/ipp/print", "/ipp", "/"];

/// Attribute values this decoder emits (camelCase over the bridge).
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IppValue {
    /// number / range / resolution / text.
    #[serde(rename = "type")]
    pub kind: &'static str,
    /// Integer and enum values.
    pub value: Option<i64>,
    /// Text, range ("min~max") and resolution ("x×y unit") renderings.
    pub text: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IppAttribute {
    pub name: String,
    pub values: Vec<IppValue>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IppResponse {
    /// The printer URI that answered, e.g. `ipp://192.168.55.179:631/ipp/print`.
    pub uri: String,
    /// IPP status-code (0 = successful-ok; 0x0400–0x04FF client errors,
    /// 0x0500–0x05FF server errors).
    pub status: u16,
    pub attributes: Vec<IppAttribute>,
}

/* ------------------------------------------------------------------ *
 * Encoding
 */

fn be16(v: u16) -> [u8; 2] {
    v.to_be_bytes()
}

fn attr(tag: u8, name: &str, value: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    out.extend(be16(name.len() as u16));
    out.extend_from_slice(name.as_bytes());
    out.extend(be16(value.len() as u16));
    out.extend_from_slice(value);
    out
}

/// A Get-Printer-Attributes request for `attributes`: the first value
/// carries the `requested-attributes` name, the rest are additional values
/// with an empty name (the IPP 1.1 encoding of a multi-valued attribute —
/// repeating the name is a bad request on several agents).
pub fn encode_get_printer_attributes(printer_uri: &str, attributes: &[String], request_id: u32) -> Vec<u8> {
    let mut out = vec![0x02, 0x01]; // IPP/1.1
    out.extend(be16(0x000b)); // Get-Printer-Attributes
    out.extend(request_id.to_be_bytes());
    out.push(0x01); // operation-attributes-tag
    out.extend(attr(0x47, "attributes-charset", b"utf-8"));
    // Optional by the spec, but HP JetDirect agents answer a request
    // without it with client-error-bad-request — so it always travels.
    out.extend(attr(0x48, "attributes-natural-language", b"en"));
    out.extend(attr(0x45, "printer-uri", printer_uri.as_bytes()));
    for (i, a) in attributes.iter().enumerate() {
        out.extend(attr(0x44, if i == 0 { "requested-attributes" } else { "" }, a.as_bytes()));
    }
    out.push(0x03); // end-of-attributes-tags
    out
}

/* ------------------------------------------------------------------ *
 * Decoding
 */

/// Text of an IPP status code — what the status dialog shows.
pub fn status_text(code: u16) -> &'static str {
    match code {
        0x0000 => "successful-ok",
        0x0001 => "successful-ok-ignored-or-substituted-attributes",
        0x0400 => "client-error-bad-request",
        0x0401 => "client-error-forbidden",
        0x0402 => "client-error-unauthenticated",
        0x0403 => "client-error-unauthorized",
        0x0404 => "client-error-not-possible",
        0x0405 => "client-error-timeout",
        0x0406 => "client-error-not-found",
        0x0407 => "client-error-gone",
        0x0500 => "server-error-internal-error",
        0x0501 => "server-error-operation-not-supported",
        0x0502 => "server-error-service-unavailable",
        0x0503 => "server-error-version-not-supported",
        0x0504 => "server-error-device-error",
        0x0505 => "server-error-temporary-error",
        0x0506 => "server-error-not-accepting-jobs",
        0x0507 => "server-error-busy",
        0x0508 => "server-error-job-canceled",
        0x0509 => "server-error-multiple-document-jobs-not-supported",
        _ => if (0x0400..=0x04ff).contains(&code) { "client-error" } else if (0x0500..=0x05ff).contains(&code) { "server-error" } else { "unknown" },
    }
}

/// Decode the body of a Get-Printer-Attributes response into flat
/// attributes. Collections are flattened to `name.member` (nested:
/// `name.member.sub-member`) entries — a second collection of the same
/// attribute appends to the same entries — and an additional value (empty
/// name) joins the attribute before it.
pub fn decode_response(buf: &[u8]) -> Result<IppResponse, String> {
    if buf.len() < 9 {
        return Err("IPP reply too short".into());
    }
    // The version bytes are followed by the status code and request-id.
    let status = u16::from_be_bytes([buf[2], buf[3]]);
    let mut i = 8;
    let mut attributes: Vec<IppAttribute> = Vec::new();
    // Outside a collection: the attribute an additional value belongs to.
    let mut current: Option<String> = None;
    // Inside: the path of names down to the member being filled, plus the
    // name of the collection attribute itself (a further collection value
    // repeats it with an empty name).
    let mut path: Vec<String> = Vec::new();
    let mut depth: usize = 0;
    let mut collection: Option<String> = None;
    let mut ended = false;
    while i < buf.len() {
        let tag = buf[i];
        i += 1;
        // Group delimiter tags (0x00–0x0f) and end-of-attributes (0x03).
        if tag <= 0x0f {
            if tag == 0x03 {
                ended = true;
                break;
            }
            current = None;
            path.clear();
            depth = 0;
            continue;
        }
        let read_u16 = |i: &mut usize| -> Result<u16, String> {
            if *i + 2 > buf.len() {
                return Err("IPP reply truncated".into());
            }
            let v = u16::from_be_bytes([buf[*i], buf[*i + 1]]);
            *i += 2;
            Ok(v)
        };
        let name_len = read_u16(&mut i)?;
        if i + name_len as usize > buf.len() {
            return Err("IPP reply truncated".into());
        }
        let name = String::from_utf8_lossy(&buf[i..i + name_len as usize]).into_owned();
        i += name_len as usize;
        let value_len = read_u16(&mut i)?;
        if i + value_len as usize > buf.len() {
            return Err("IPP reply truncated".into());
        }
        let value = &buf[i..i + value_len as usize];
        i += value_len as usize;
        // begCollection has an empty value; the members follow as
        // memberAttrName / value pairs until endCollection.
        let value_tag = tag;
        let (kind, num, text): (&'static str, Option<i64>, Option<String>) = match value_tag {
            0x21 | 0x23 if value.len() == 4 => ("number", Some(i32::from_be_bytes([value[0], value[1], value[2], value[3]]) as i64), None),
            0x33 if value.len() == 8 => ("range", None, Some(format!("{}~{}", i32::from_be_bytes([value[0], value[1], value[2], value[3]]), i32::from_be_bytes([value[4], value[5], value[6], value[7]])))),
            0x32 if value.len() == 9 => ("resolution", None, Some(format!("{}×{} {}", i32::from_be_bytes([value[0], value[1], value[2], value[3]]), i32::from_be_bytes([value[4], value[5], value[6], value[7]]), if value[8] == 3 { "dpi" } else { "per inch" }))),
            0x34 => ("collection", None, None),
            0x37 => ("endCollection", None, None),
            0x4a => ("member", None, Some(String::from_utf8_lossy(value).into_owned())),
            t if (0x40..=0x4f).contains(&t) || t == 0x30 => ("text", None, Some(String::from_utf8_lossy(value).into_owned())),
            0x35 | 0x36 if value.len() >= 4 => {
                // textWithLanguage / nameWithLanguage: language len+bytes, text len+bytes.
                let lang_len = u16::from_be_bytes([value[0], value[1]]) as usize;
                let text_at = 2 + lang_len;
                let text_len = value.get(text_at..text_at + 2).map(|b| u16::from_be_bytes([b[0], b[1]]) as usize).unwrap_or(0);
                let text = value.get(text_at + 2..text_at + 2 + text_len).map(|b| String::from_utf8_lossy(b).into_owned()).unwrap_or_default();
                ("text", None, Some(text))
            }
            _ => ("text", None, Some(String::from_utf8_lossy(value).into_owned())),
        };
        match kind {
            "collection" => {
                if depth == 0 {
                    // The attribute's own name, or the empty name of a
                    // further collection value of the same attribute.
                    let top = if name.is_empty() { collection.clone().unwrap_or_default() } else { name.clone() };
                    collection = Some(top.clone());
                    path = vec![top];
                }
                depth += 1;
                continue;
            }
            "endCollection" => {
                depth = depth.saturating_sub(1);
                path.truncate(depth.max(if depth == 0 { 0 } else { 1 }));
                continue;
            }
            "member" => {
                let member = text.unwrap_or_default();
                if depth == 0 {
                    // A member name outside a collection: tolerate as a new attribute.
                    path = vec![member.clone()];
                    depth = 1;
                    collection = Some(member);
                } else {
                    path.truncate(depth);
                    path.push(member);
                }
                continue;
            }
            _ => {}
        }
        let target = if depth > 0 { path.join(".") } else if name.is_empty() { current.clone().unwrap_or_default() } else { name.clone() };
        if depth == 0 {
            current = Some(target.clone());
        }
        let new_value = IppValue { kind, value: num, text };
        if let Some(at) = attributes.iter().position(|a| a.name == target) {
            attributes[at].values.push(new_value);
            continue;
        }
        attributes.push(IppAttribute { name: target, values: vec![new_value] });
    }
    if !ended {
        return Err("IPP reply truncated (no end-of-attributes tag)".into());
    }
    Ok(IppResponse { uri: String::new(), status, attributes })
}

/* ------------------------------------------------------------------ *
 * One HTTP round trip
 */

/// POST an IPP body to `host:port` + `path` and return the IPP body of the
/// answer. HTTP/1.1 with `Connection: close`; a chunked body is decoded.
pub(crate) fn http_post_ipp(host: &str, port: u16, path: &str, body: &[u8], timeout_ms: u64) -> Result<(u16, Vec<u8>), String> {
    let timeout = Duration::from_millis(timeout_ms.max(500));
    let addr = crate::epsonprint::snmp::join_host_port(host, port)
        .to_socket_addrs()
        .map_err(|e| format!("{host} did not resolve: {e}"))?
        .next()
        .ok_or_else(|| format!("{host} did not resolve to an address"))?;
    let mut stream = TcpStream::connect_timeout(&addr, timeout).map_err(|e| format!("IPP connect {host}:{port} failed: {e} — is the printer on the network?"))?;
    stream.set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    // The Host header must not carry an IPv6 literal unbracketed.
    let host_header = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: {host_header}\r\nUser-Agent: Anchorworks\r\nContent-Type: application/ipp\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(request.as_bytes()).map_err(|e| format!("IPP send failed: {e}"))?;
    stream.write_all(body).map_err(|e| format!("IPP send failed: {e}"))?;
    let mut raw = Vec::new();
    // Read until the body is complete by its own account — Content-Length
    // or the terminating chunk — not until EOF: many printers send the
    // answer and then hold the socket open for a while, and waiting for
    // the close would cost a read timeout on every request.
    let mut chunk = [0u8; 8192];
    let deadline = std::time::Instant::now() + timeout * 2;
    let mut header_end: Option<usize> = None;
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    loop {
        if let Some(h) = header_end {
            let body_len = raw.len() - h - 4;
            let complete = match content_length {
                Some(cl) => body_len >= cl,
                // Chunked without a length: complete once the chunks parse
                // (a truncated stream fails to decode).
                None if chunked => decode_chunked(&raw[h + 4..]).is_ok(),
                None => false,
            };
            if complete {
                break;
            }
        }
        if std::time::Instant::now() > deadline {
            break;
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                raw.extend_from_slice(&chunk[..n]);
                if raw.len() > 4 * 1024 * 1024 {
                    return Err("IPP reply exceeded 4 MB".into());
                }
                if header_end.is_none() {
                    if let Some(h) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&raw[..h]).to_ascii_lowercase();
                        chunked = header.contains("transfer-encoding: chunked");
                        content_length = header
                            .lines()
                            .find(|l| l.starts_with("content-length:"))
                            .and_then(|l| l.split(':').nth(1))
                            .and_then(|v| v.trim().parse::<usize>().ok());
                        header_end = Some(h);
                    }
                }
            }
            // A timeout or reset after the headers arrived ends a body the
            // server never delimited; before them it is a real failure.
            Err(e) => {
                if header_end.is_some() {
                    break;
                }
                return Err(format!("IPP receive failed: {e}"));
            }
        }
    }
    let header_end = header_end.ok_or("IPP reply carried no HTTP header")?;
    let header = String::from_utf8_lossy(&raw[..header_end]).to_ascii_lowercase();
    let mut body = raw[header_end + 4..].to_vec();
    if header.contains("transfer-encoding: chunked") {
        body = decode_chunked(&body)?;
    }
    let status = header
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    Ok((status, body))
}

/// Decode a chunked transfer body.
fn decode_chunked(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        let line_end = body[i..].windows(2).position(|w| w == b"\r\n").ok_or("chunked reply truncated")?;
        let size = usize::from_str_radix(String::from_utf8_lossy(&body[i..i + line_end]).trim().split(';').next().unwrap_or("0"), 16).map_err(|e| format!("bad chunk size: {e}"))?;
        i += line_end + 2;
        if size == 0 {
            return Ok(out);
        }
        if i + size > body.len() {
            return Err("chunked reply truncated".into());
        }
        out.extend_from_slice(&body[i..i + size]);
        i += size + 2;
    }
}

/// Ask the printer for `attributes` over IPP: the first path that answers
/// wins. A 404 / client-error-not-found moves on to the next path.
pub fn get_printer_attributes(host: &str, port: u16, paths: &[&str], attributes: &[String], timeout_ms: u64) -> Result<IppResponse, String> {
    let paths = if paths.is_empty() { &IPP_PATHS } else { paths };
    let host = host.trim();
    if host.is_empty() {
        return Err("no printer address — set the IP address first".into());
    }
    let mut last = String::from("no IPP answer");
    for (n, path) in paths.iter().enumerate() {
        let uri = if host.contains(':') { format!("ipp://[{host}]:{port}{path}") } else { format!("ipp://{host}:{port}{path}") };
        let body = encode_get_printer_attributes(&uri, attributes, n as u32 + 1);
        match http_post_ipp(host, port, path, &body, timeout_ms) {
            Ok((200, body)) => {
                let mut reply = decode_response(&body)?;
                if reply.status == 0x0406 || reply.status == 0x0501 {
                    // not-found / operation-not-supported on this path: try the next.
                    last = format!("{path}: {}", status_text(reply.status));
                    continue;
                }
                reply.uri = uri;
                return Ok(reply);
            }
            Ok((status, _)) => last = format!("{path}: HTTP {status}"),
            Err(e) => last = format!("{path}: {e}"),
        }
    }
    Err(format!("IPP: {last} — is the printer on and does it support IPP (port {port})?"))
}

/// One IPP Get-Printer-Attributes over the bridge.
#[tauri::command]
pub async fn ipp_get_printer_attributes(
    host: String,
    attributes: Vec<String>,
    port: Option<u16>,
    paths: Option<Vec<String>>,
    timeout_ms: Option<u64>,
) -> Result<IppResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        get_printer_attributes(&host, port.unwrap_or(631), &paths.unwrap_or_default().iter().map(|s| s.as_str()).collect::<Vec<_>>(), &attributes, timeout_ms.unwrap_or(2500))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    /// The request carries the operation, the charset, the printer URI and
    /// one keyword per requested attribute.
    #[test]
    fn encodes_get_printer_attributes() {
        let req = encode_get_printer_attributes("ipp://192.168.55.179:631/ipp/print", &s(&["printer-state", "marker-levels"]), 7);
        assert_eq!(&req[..8], &[0x02, 0x01, 0x00, 0x0b, 0x00, 0x00, 0x00, 0x07]);
        assert_eq!(req[8], 0x01, "operation-attributes-tag");
        assert!(req.windows(b"attributes-charset".len()).any(|w| w == b"attributes-charset"));
        assert!(req.windows(b"ipp://192.168.55.179:631/ipp/print".len()).any(|w| w == b"ipp://192.168.55.179:631/ipp/print"));
        assert_eq!(req.iter().filter(|&&b| b == 0x44).count(), 2, "one keyword tag per attribute");
        assert_eq!(req.windows(b"requested-attributes".len()).filter(|w| *w == b"requested-attributes").count(), 1, "only the first value carries the name");
        assert_eq!(*req.last().unwrap(), 0x03, "end-of-attributes");
    }

    /// Build a response body: group tags and attributes in order.
    fn response(status: u16, parts: &[u8]) -> Vec<u8> {
        let mut out = vec![0x02, 0x01];
        out.extend(status.to_be_bytes());
        out.extend([0, 0, 0, 1]);
        out.extend_from_slice(parts);
        out.push(0x03);
        out
    }

    /// Numbers, enums, keywords and additional values decode; collections
    /// flatten to member entries.
    #[test]
    fn decodes_attributes_and_collections() {
        let mut parts = vec![0x04];
        parts.extend(attr(0x23, "printer-state", &3i32.to_be_bytes()));
        parts.extend(attr(0x44, "printer-state-reasons", b"none"));
        parts.extend(attr(0x44, "printer-state-reasons", b"media-empty-report"));
        // A collection: media-col-ready (named on begCollection) with a
        // nested media-size member.
        parts.push(0x34);
        parts.extend(be16("media-col-ready".len() as u16));
        parts.extend_from_slice(b"media-col-ready");
        parts.extend(be16(0));
        parts.extend(attr(0x4a, "", b"media-size"));
        parts.push(0x34);
        parts.extend(be16(0));
        parts.extend(be16(0));
        parts.extend(attr(0x4a, "", b"x-dimension"));
        parts.extend(attr(0x21, "", &21000i32.to_be_bytes()));
        parts.extend(attr(0x4a, "", b"y-dimension"));
        parts.extend(attr(0x21, "", &29700i32.to_be_bytes()));
        parts.push(0x37);
        parts.extend(be16(0));
        parts.extend(be16(0));
        // A second media value of the same collection attribute.
        parts.push(0x34);
        parts.extend(be16(0));
        parts.extend(be16(0));
        parts.extend(attr(0x4a, "", b"media-size"));
        parts.extend(attr(0x4a, "", b"x-dimension"));
        parts.extend(attr(0x21, "", &21590i32.to_be_bytes()));
        parts.push(0x37);
        parts.extend(be16(0));
        parts.extend(be16(0));
        parts.push(0x37);
        parts.extend(be16(0));
        parts.extend(be16(0));
        parts.extend(attr(0x41, "printer-make-and-model", b"KONICA MINOLTA C360i"));
        parts.extend(attr(0x33, "media-supported", &[21000i32.to_be_bytes(), 29700i32.to_be_bytes()].concat()));
        let r = decode_response(&response(0, &parts)).unwrap();
        assert_eq!(r.status, 0);
        let get = |n: &str| r.attributes.iter().find(|a| a.name == n).map(|a| a.values.clone());
        assert_eq!(get("printer-state").unwrap()[0].value, Some(3));
        assert_eq!(get("printer-state-reasons").unwrap().iter().map(|v| v.text.as_deref()).collect::<Vec<_>>(), [Some("none"), Some("media-empty-report")]);
        assert_eq!(get("printer-make-and-model").unwrap()[0].text.as_deref(), Some("KONICA MINOLTA C360i"));
        assert_eq!(get("media-col-ready.media-size.x-dimension").unwrap().iter().map(|v| v.value).collect::<Vec<_>>(), [Some(21000), Some(21590)]);
        assert_eq!(get("media-col-ready.media-size.y-dimension").unwrap()[0].value, Some(29700));
        assert_eq!(get("media-supported").unwrap()[0].text.as_deref(), Some("21000~29700"));
        // The "additional value" of a keyword keeps its attribute.
        let mut two = vec![0x04];
        two.extend(attr(0x44, "marker-names", b"Black"));
        two.extend(attr(0x44, "", b"Cyan"));
        let r = decode_response(&response(0, &two)).unwrap();
        assert_eq!(r.attributes.len(), 1);
        assert_eq!(r.attributes[0].values.len(), 2);
    }

    /// Status words, and truncation that must Err rather than panic.
    #[test]
    fn status_words_and_truncated_replies() {
        assert_eq!(status_text(0), "successful-ok");
        assert_eq!(status_text(0x0406), "client-error-not-found");
        assert_eq!(status_text(0x0501), "server-error-operation-not-supported");
        assert_eq!(status_text(0x0400), "client-error-bad-request");
        assert_eq!(status_text(0x06aa), "unknown");
        let good = response(0, &attr(0x44, "printer-state-reasons", b"none"));
        for cut in 0..good.len() {
            assert!(decode_response(&good[..cut]).is_err(), "prefix {cut} decoded");
        }
        // A member value without its collection is tolerated.
        let mut odd = vec![0x04];
        odd.extend(attr(0x21, "printer-up-time", &5i32.to_be_bytes()));
        let r = decode_response(&response(0, &odd)).unwrap();
        assert_eq!(r.attributes[0].name, "printer-up-time");
    }

    /// Chunked bodies reassemble; a bad size is an Err.
    #[test]
    fn chunked_bodies_reassemble() {
        let body = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        assert_eq!(decode_chunked(body).unwrap(), b"hello world");
        assert!(decode_chunked(b"zz\r\nx").is_err());
        assert!(decode_chunked(b"5\r\nabc").is_err());
    }
}

/// Live check against a real printer: `cargo test live_ipp -- --ignored
/// --nocapture` with `AW_IPP_HOST` set.
#[cfg(test)]
mod live {
    use super::*;

    #[test]
    #[ignore]
    fn live_ipp_against_a_printer() {
        let Ok(host) = std::env::var("AW_IPP_HOST") else { return };
        let attrs: Vec<String> = [
            "printer-make-and-model", "printer-state", "printer-state-reasons", "printer-up-time", "queued-job-count",
            "marker-names", "marker-types", "marker-levels", "marker-high-levels", "marker-low-levels", "marker-colors",
            "media-ready", "media-col-ready", "printer-device-id", "printer-alert-description", "printer-console-description",
            "printer-input-tray", "printer-supply", "printer-supply-description", "printer-alert", "printer-uri-supported",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let t0 = std::time::Instant::now();
        let r = get_printer_attributes(&host, 631, &[], &attrs, 6000).expect("ipp answer");
        eprintln!("IPP {} status {:#06x} in {} ms", r.uri, r.status, t0.elapsed().as_millis());
        for a in &r.attributes {
            eprintln!("  {} = {:?}", a.name, a.values.iter().map(|v| v.value.map(|n| n.to_string()).or_else(|| v.text.clone())).collect::<Vec<_>>());
        }
    }
}
