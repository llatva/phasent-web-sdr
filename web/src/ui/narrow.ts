import { createSignal } from 'solid-js';

/** Phones, upright or on their side, and narrow windows. style.css has the same condition. */
const query = matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)');
const [narrow, setNarrow] = createSignal(query.matches);
query.addEventListener('change', () => setNarrow(query.matches));

export { narrow };
