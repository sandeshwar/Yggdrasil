import { titleCase } from '../src/utils';

export function Header() {
  return <h1>{titleCase('demo project')}</h1>;
}
