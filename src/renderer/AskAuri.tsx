import { MessageSquareText } from 'lucide-react';
import './ask-auri.css';

export function AskAuri({
  about,
  ask,
  variant = 'inline',
}: {
  about: string;
  ask: () => void;
  variant?: 'inline' | 'header' | 'action' | 'frame';
}) {
  const label = 'Ask Auri about ' + about;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={'auri-ask auri-' + variant + (variant === 'action' ? ' small' : '')}
      onClick={ask}
    >
      <MessageSquareText size={14} aria-hidden="true" />
      {variant !== 'inline' && 'Ask Auri'}
    </button>
  );
}
