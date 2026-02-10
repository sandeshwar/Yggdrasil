import { useState } from 'react';
import { formatCount } from './format';

export function Counter() {
  const [count, setCount] = useState(0);
  return (
    <section>
      <button onClick={() => setCount((value) => value + 1)}>Increment</button>
      <p>{formatCount(count)}</p>
    </section>
  );
}
