// Contact page component
import { useState } from 'react';
import { Card } from '../components/Shared/Card';
import { Input } from '../components/Shared/Input';
import { Button } from '../components/Shared/Button';
import { isValidEmail } from '../utils';
import './ContactPage.css';

export function ContactPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const handleSubmit = () => {
    const newErrors: Record<string, string> = {};

    if (!name) newErrors.name = 'Name is required';
    if (!email) newErrors.email = 'Email is required';
    else if (!isValidEmail(email)) newErrors.email = 'Invalid email';
    if (!message) newErrors.message = 'Message is required';

    setErrors(newErrors);

    if (Object.keys(newErrors).length === 0) {
      console.log('Form submitted:', { name, email, message });
      // Submit logic
    }
  };

  return (
    <div className="contact-page">
      <h1>Contact</h1>
      <Card title="Get in touch">
        <Input
          label="Name"
          value={name}
          onChange={setName}
          error={errors.name}
        />
        <Input
          label="Email"
          type="email"
          value={email}
          onChange={setEmail}
          error={errors.email}
        />
        <div className="input-group">
          <label className="input-label">Message</label>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="textarea"
            rows={5}
          />
          {errors.message && <span className="input-error-text">{errors.message}</span>}
        </div>
        <Button onClick={handleSubmit}>Send Message</Button>
      </Card>
    </div>
  );
}
