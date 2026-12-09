import React, { useState } from 'react';
import {
  EntityHeading,
  KeyValue,
  Panel,
  Status,
  TextButton,
  sourceBrand,
  type KeyValueItem,
  ago,
} from '@shared/web-ui/ui';
import { sourceLabel } from './source-label';
import { folderRoots } from './folder-roots';
import { accountLabel, describeCadence } from './format';
import { sourceStatus } from './source-status';
import { useSourceDescriptors } from './sources-registry';
import { FixButtons, SourceMenu, type SourceEntry } from './source-actions';

/** What is wrong, in words, and what fixes it. */
export function SourceProblem(props: {
  entry: SourceEntry;
  onReconnect: () => void;
}): React.ReactElement | null {
  const a = props.entry.account;
  const status = sourceStatus(a);
  const [why, setWhy] = useState(false);
  if (status.label === null) return null;
  // A problem with no fix (a notice) still shows its label and sentence.
  if (status.fixes.length === 0) {
    if (status.problem === null) return null;
    return (
      <div className="src-problem">
        <Status tone={status.tone}>{status.label}</Status>
        <p className="src-problem-why">
          {status.problem.title}. {status.problem.sub}
        </p>
      </div>
    );
  }
  return (
    <div className="src-problem">
      <Status tone={status.tone}>{status.label}</Status>
      <div className="src-problem-acts">
        <FixButtons
          entry={props.entry}
          fixes={status.fixes}
          tone={status.tone === 'err' ? 'err' : 'other'}
          onReconnect={props.onReconnect}
        />
        {a.lastError && (
          <TextButton aria-expanded={why} onClick={() => setWhy((w) => !w)}>
            Why?
          </TextButton>
        )}
      </div>
      {why && a.lastError && <p className="src-problem-why">{a.lastError}</p>}
    </div>
  );
}

/** The selected source beside the list: who it is, what's wrong, the
 *  facts, and the way to its page. */
export function SourcePanel(props: {
  entry: SourceEntry;
  onOpen: () => void;
  onReconnect: () => void;
}): React.ReactElement {
  const { entry } = props;
  const a = entry.account;
  const descriptors = useSourceDescriptors();
  const descriptor = descriptors?.find((d) => d.id === a.source);
  const name = sourceLabel(a.source, descriptors);
  const status = sourceStatus(a);
  const roots = descriptor?.folderScope ? folderRoots(a) : null;
  const facts: KeyValueItem[] = [
    {
      label: 'Items',
      value:
        status.importPercent != null
          ? `${entry.docCount.toLocaleString()} · importing, ${status.importPercent}%`
          : entry.docCount.toLocaleString(),
    },
    {
      label: 'Last item',
      value: ago(entry.recent[0]?.ts, Date.now(), 'words') || '—',
    },
    {
      label: 'Checks',
      value: describeCadence(a.cadence ?? descriptor?.cadence),
    },
    ...(roots
      ? [
          {
            label: 'What’s tracked',
            value:
              roots.length === 0
                ? 'Nothing chosen yet'
                : roots.map((r) => r.name).join(', '),
          },
        ]
      : []),
  ];
  return (
    <Panel aria-label={name} className="src-panel">
      <EntityHeading
        brand={sourceBrand(a.source, { name })}
        title={name}
        meta={accountLabel(a)}
      >
        <SourceMenu
          entry={entry}
          name={name}
          onReconnect={
            descriptor?.hasReauthenticate ? props.onReconnect : undefined
          }
        />
      </EntityHeading>
      <SourceProblem entry={entry} onReconnect={props.onReconnect} />
      <KeyValue items={facts} />
      <div className="src-panel-foot">
        <TextButton onClick={props.onOpen}>Open {name}</TextButton>
      </div>
    </Panel>
  );
}
