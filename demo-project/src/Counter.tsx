import { useState } from 'react';
import { formatCount } from './format';
import { useCounter } from './hooks';

export function Counter() {
  const [count, setCount] = useState(0);
  const { count: hookCount, increment, decrement } = useCounter(0);

  return (
    <section>
      <button onClick={() => setCount((value) => value + 1)}>Increment</button>
      <p>{formatCount(count)}</p>
      <div className="mt-4">
        <p>Hook counter: {hookCount}</p>
        <button onClick={increment}>+</button>
        <button onClick={decrement}>-</button>
      </div>
    </section>
  );
}
