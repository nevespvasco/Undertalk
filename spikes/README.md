# spikes/

Throwaway measurement scripts behind an ADR. Not run by `npm test`, not shipped. `text-model-bench.js` backs ADR 0010: it starts
a `llama-server`, asks for meeting notes (EN, PT, and a ~6k-token meeting) and prints answers plus timings.
