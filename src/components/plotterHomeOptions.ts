/**
 * Wordings the main line and the Machine tab share: where the job sits
 * relative to the origin, and which of the design's corners the head
 * points at. Kept in one place so the two surfaces never disagree.
 */

export const PLACEMENT_OPTIONS = [
  { value: 'job', label: 'Job at the blade (start where the head is)', title: 'The corner of the design nearest the origin sits exactly where the blade is — move the head to where the cut should start. Where the artwork sits on the page does not matter.' },
  { value: 'page', label: 'Job at its page position', title: 'The design is cut where it sits on the page, measured from the page corner at the origin. For print-and-cut and page-true work.' },
] as const;

export const ORIGIN_OPTIONS = [
  { value: 'top-left', bottomLeft: false, label: 'Top-left origin', title: 'The head points at the design’s top-left corner; the machine cuts right and down from there.' },
  { value: 'bottom-left', bottomLeft: true, label: 'Bottom-left origin', title: 'The head points at the design’s bottom-left corner; the machine cuts right and up from there (the usual vinyl-cutter setting).' },
] as const;
