/**
 * Twiddle's issue panel: a face, a five-step knob, and a plain answer to
 * "why is this stuck?". All five answers arrive together, so turning the knob
 * is instant and never makes another request.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge, Box, Button, ButtonGroup, DynamicTable, Heading, Image, Inline, Label,
  Lozenge, Range, SectionMessage, Spinner, Stack, Strong, Text,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';
import face1 from './faces/level-1.png';
import face2 from './faces/level-2.png';
import face3 from './faces/level-3.png';
import face4 from './faces/level-4.png';
import face5 from './faces/level-5.png';

const FACES = [face1, face2, face3, face4, face5];
const FACE_DESCRIPTIONS = [
  'Twiddle looking puzzled', 'Twiddle smiling', 'Twiddle winking',
  'Twiddle wearing glasses', 'Twiddle wearing glasses with a knowing smile',
];
const FIRST_LEVEL = 1;
const LAST_LEVEL = 5;
const LOAD_ERROR = 'Twiddle could not load just now. Please try again.';

/** The line of work, from this issue to the job that must be done first. */
const WaitingLine = ({ path, level }) => (
  <Stack space="space.075">
    {path.map((job, index) => {
      const isRoot = index === path.length - 1;
      const label = level === 1 ? job.summary || job.key : `${job.key}: ${job.summary}`;
      return (
        <Inline key={job.key} space="space.100" alignBlock="center">
          <Badge appearance={isRoot ? 'important' : 'default'}>{path.length - index}</Badge>
          <Text>{isRoot ? <Strong>{label}</Strong> : label}</Text>
          {isRoot && <Lozenge appearance="success" isBold>Start here</Lozenge>}
          {index === 0 && <Lozenge>You are here</Lozenge>}
        </Inline>
      );
    })}
  </Stack>
);

const RECEIPT_COLUMNS = {
  cells: ['Key', 'Summary', 'Status', 'Assignee', 'Blocked by', 'Last updated']
    .map((title) => ({ key: title, content: title })),
};

/** "2026-12-22T10:27:11.000-0600" becomes "2026-12-22 10:27". */
const readableTime = (timestamp) => (timestamp ? timestamp.slice(0, 16).replace('T', ' ') : 'Unknown');

/** Level 5: the stored facts behind every sentence. */
const Receipts = ({ items }) => (
  <DynamicTable
    head={RECEIPT_COLUMNS}
    rows={items.map((item) => ({
      key: item.key,
      cells: [item.key, item.summary, item.status, item.assignee, item.blockedBy.join(', ') || 'Nothing', readableTime(item.updated)]
        .map((content, index) => ({ key: `${item.key}-${index}`, content })),
    }))}
  />
);

const App = () => {
  const [result, setResult] = useState(null);
  const [level, setLevel] = useState(FIRST_LEVEL);
  const [chatError, setChatError] = useState(false);

  const load = async () => {
    setResult(null);
    try {
      setResult((await invoke('getIssueExplanation')) ?? { ok: false, error: LOAD_ERROR });
    } catch (error) {
      console.error('Twiddle panel failed to load:', error);
      setResult({ ok: false, error: LOAD_ERROR });
    }
  };

  useEffect(() => { load(); }, []);

  const askTwiddle = async () => {
    setChatError(false);
    try {
      await rovo.open({
        type: 'forge',
        agentName: 'Twiddle',
        agentKey: 'twiddle-standup-agent',
        prompt: `What is really blocking ${result.issueKey}?`,
      });
    } catch (error) {
      console.error('Could not open Rovo Chat:', error);
      setChatError(true);
    }
  };

  if (!result) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" />
        <Text>Twiddle is following the trail...</Text>
      </Inline>
    );
  }

  if (!result.ok) {
    return (
      <Stack space="space.100" alignInline="start">
        <SectionMessage appearance="warning" title="Hmm, that did not work">
          <Text>{result.error}</Text>
        </SectionMessage>
        <Button onClick={load}>Try again</Button>
      </Stack>
    );
  }

  const answer = result.levels[level - 1];

  return (
    <Stack space="space.200">
      <Inline space="space.200" alignBlock="center">
        <Image src={FACES[level - 1]} alt={FACE_DESCRIPTIONS[level - 1]} width="120" height="120" />
        <Stack space="space.075" grow="fill">
          <Heading as="h2" size="medium">{answer.headline}</Heading>
          {answer.story.map((sentence) => <Text key={sentence}>{sentence}</Text>)}
        </Stack>
      </Inline>

      {result.path.length > 0 && <WaitingLine path={result.path} level={level} />}

      <SectionMessage appearance={answer.mood === 'confirmation' ? 'confirmation' : 'info'} title="What to do next">
        <Text>{answer.nextStep}</Text>
      </SectionMessage>

      <Box>
        <Label labelFor="twiddle-level">{`Turn the knob for more detail: ${level} · ${answer.name}`}</Label>
        <Range
          id="twiddle-level"
          name="twiddle-level"
          min={FIRST_LEVEL}
          max={LAST_LEVEL}
          step={1}
          value={level}
          onChange={(value) => setLevel(Number(value))}
        />
      </Box>

      <ButtonGroup>
        <Button isDisabled={level === FIRST_LEVEL} onClick={() => setLevel(level - 1)}>Simpler, please</Button>
        <Button isDisabled={level === LAST_LEVEL} onClick={() => setLevel(level + 1)}>More detail</Button>
        <Button appearance="primary" onClick={askTwiddle}>Ask Twiddle</Button>
      </ButtonGroup>
      {chatError && <Text>Rovo Chat did not open. Open it yourself and choose the Twiddle agent.</Text>}

      {answer.showReceipts && <Receipts items={result.receipts} />}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
