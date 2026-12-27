// Canvas and exported SVGs need literal colors. These values also supply
// the corresponding CSS custom properties on the document root.
export const themes = {
  light: {
    ink: '#1c1e1c',
    panel: '#ffffff',
    dim: '#595c56',
    inverse: '#ffffff',
    signal: '#f04416',
    caller: '#3557ac',
    neutral: '#656965',
    floor: '#d6d9d2',
    paper: '#f4f5f1',
    outline: '#8a8e85',
    folder: '#99600c',
    secondary: '#d2d5cf',
  },
  dark: {
    ink: '#f1f2ec',
    panel: '#1d201f',
    dim: '#afb5af',
    inverse: '#171918',
    signal: '#ff7046',
    caller: '#8aafff',
    neutral: '#a1aaa4',
    floor: '#323633',
    paper: '#141615',
    outline: '#606860',
    folder: '#e8b464',
    secondary: '#50564e',
  },
};

export type Scheme = keyof typeof themes;
export type ThemeColors = (typeof themes)[Scheme];

const palette: Record<string, [string, string]> = {
  TypeScript: ['#335bab', '#86adff'],
  TSX: ['#197382', '#72c9dc'],
  JavaScript: ['#966206', '#f6bd55'],
  JSX: ['#157484', '#69c7dc'],
  CSS: ['#87439b', '#cd9fea'],
  SCSS: ['#943364', '#eb9aca'],
  Python: ['#856011', '#f3bf65'],
  Rust: ['#9d3924', '#f09377'],
  Go: ['#136e7a', '#6bd8de'],
  Java: ['#a94327', '#ff967c'],
  Kotlin: ['#7e40ab', '#d09ffb'],
  Ruby: ['#ac2737', '#ff8799'],
  HTML: ['#b43e16', '#ff956c'],
  JSON: ['#5d6c21', '#b6cf7b'],
  Markdown: ['#585e69', '#b4bdce'],
  C: ['#3c589d', '#89b5ff'],
  'C++': ['#3f499f', '#9cafff'],
  'C#': ['#73368d', '#ca9cf2'],
  PHP: ['#514489', '#b9adee'],
  Swift: ['#b23b1d', '#ff9276'],
  Vue: ['#17654f', '#76cead'],
  Shell: ['#32652c', '#97cf85'],
  YAML: ['#93304d', '#f498ae'],
  SQL: ['#30598a', '#91bfea'],
  Text: ['#54575b', '#b4bbb7'],
};
export function languageColor(language: string, scheme: Scheme) {
  const colors = Object.prototype.hasOwnProperty.call(palette, language) ? palette[language] : palette.Text;
  return colors[scheme === 'dark' ? 1 : 0];
}
