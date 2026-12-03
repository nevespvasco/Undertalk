// The level meters (the recording bar) draw 0 to 5 bars from the audio level (0 to 1). Pure, so it is tested without a page.
export const meterBars = (v) => Math.min(5, Math.round(Math.sqrt(v || 0) * 14));

// Does a new level draw the same bars as the old one? Then there is nothing to change on screen. The level arrives about 8 times a
// second, and redrawing the bar means building its HTML, parsing it and comparing it with what is there.
export const sameBars = (a, b) => meterBars(a?.mic) === meterBars(b?.mic) && meterBars(a?.system) === meterBars(b?.system);
