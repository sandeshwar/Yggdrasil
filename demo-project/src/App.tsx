import { Header } from '../components/Header';
import { Counter } from './Counter';
import { LoginForm } from '../components/LoginForm';
import { TodoList } from '../components/TodoList';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import '../styles/global.css';
import '../styles/components.css';

export function App() {
  return (
    <main className="min-h-screen p-8">
      <Header />
      <Counter />
      <div className="grid grid-cols-2 gap-4 mt-8">
        <LoginForm />
        <TodoList />
      </div>
      <Card title="Demo Card">
        <Button>Click Me</Button>
      </Card>
    </main>
  );
}
