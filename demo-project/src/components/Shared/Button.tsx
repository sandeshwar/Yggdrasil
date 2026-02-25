// Button component
import { cn } from '../../utils';
import './Button.css';

interface ButtonProps {
  children: React.ReactNode;
  variant?: 'primary' | 'secondary' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  onClick?: () => void;
  disabled?: boolean;
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  onClick,
  disabled = false,
}: ButtonProps) {
  return (
    <button
      className={cn('button', `button-${variant}`, `button-${size}`)}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
