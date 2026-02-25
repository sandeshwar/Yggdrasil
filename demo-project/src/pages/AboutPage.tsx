// About page component
import { Card } from '../components/Shared/Card';
import './AboutPage.css';

export function AboutPage() {
  return (
    <div className="about-page">
      <h1>About</h1>
      <Card title="Yggdrasil Demo Project">
        <p>
          This is a demo project created to showcase the features of Yggdrasil,
          a code visualization and dependency analysis tool.
        </p>
        <p>
          Explore the components, hooks, utilities, and pages to see how
          dependencies are tracked and visualized.
        </p>
      </Card>
    </div>
  );
}
