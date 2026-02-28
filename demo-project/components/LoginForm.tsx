import { Card } from './Card';
import { Button } from './Button';
import { Input } from './Input';

export function LoginForm() {
  return (
    <Card title="Login">
      <form className="space-y-4">
        <Input placeholder="Email" />
        <Input type="password" placeholder="Password" />
        <Button>Submit</Button>
      </form>
    </Card>
  );
}
