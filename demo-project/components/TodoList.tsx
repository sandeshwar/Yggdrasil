import { useState } from 'react';
import { Card } from './Card';
import { Button } from './Button';

export function TodoList() {
  const [todos, setTodos] = useState<string[]>([]);

  const addTodo = () => {
    setTodos([...todos, `Todo ${todos.length + 1}`]);
  };

  return (
    <Card title="Todos">
      <ul>
        {todos.map((todo, i) => (
          <li key={i}>{todo}</li>
        ))}
      </ul>
      <Button onClick={addTodo}>Add Todo</Button>
    </Card>
  );
}
