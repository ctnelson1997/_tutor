import { useState } from 'react';
import { NavDropdown } from 'react-bootstrap';
import type { ViewerExample } from '../types/viewer';
import { loadExample } from '../utils/viewerExamples';

interface Props {
  examples: ViewerExample[];
}

function exampleKey(ex: ViewerExample, idx: number): string {
  return ex.slug ?? `${ex.title}__${idx}`;
}

export default function ExamplePicker({ examples }: Props) {
  const [activeIdx, setActiveIdx] = useState(0);

  if (examples.length <= 1) return null;

  const handleSelect = (idx: number) => {
    const ex = examples[idx];
    if (!ex) return;
    setActiveIdx(idx);
    loadExample(ex);
  };

  const active = examples[activeIdx] ?? examples[0];

  return (
    <NavDropdown title={active.title} id="viewer-examples" align="start">
      {examples.map((ex, idx) => (
        <NavDropdown.Item
          key={exampleKey(ex, idx)}
          active={idx === activeIdx}
          onClick={() => handleSelect(idx)}
        >
          {ex.title}
        </NavDropdown.Item>
      ))}
    </NavDropdown>
  );
}
