import { useLingui } from '@lingui/react/macro';
import { ListSubheader, MenuItem, TextField } from '@mui/material';
import type { MirrorMatch, MirrorTarget } from '@tunarr/types/api';
import type { ReactNode } from 'react';
import { parseTargetKey, targetKey } from './mirrorTargets.ts';

export type MirrorTargetChoices = {
  // Library matches the server found for the title (or for the fallback).
  candidates: MirrorMatch[];
  customShows: { id: string; name: string }[];
  smartCollections: { uuid: string; name: string }[];
};

type Props = MirrorTargetChoices & {
  label: ReactNode;
  // undefined means the automatic choice; offered only with automaticLabel.
  value: MirrorTarget | undefined;
  automaticLabel?: string;
  // Movies cannot fill whole slots, so a fallback leaves them out.
  allowMovies?: boolean;
  onChange: (target: MirrorTarget | undefined) => void;
  disabled?: boolean;
};

const Automatic = 'auto';

/**
 * Picks what a listed title (or the fallback) airs: one of its library
 * matches, a custom show, a smart collection, or flex.
 */
export function MirrorTargetSelect({
  label,
  value,
  automaticLabel,
  allowMovies = true,
  candidates,
  customShows,
  smartCollections,
  onChange,
  disabled,
}: Props) {
  const { t } = useLingui();
  const matches = candidates.filter(
    (c) => allowMovies || c.target.type !== 'movie',
  );
  const selected = value ? targetKey(value) : Automatic;
  const known = new Set<string>([
    'flex',
    ...matches.map((m) => targetKey(m.target)),
    ...customShows.map((c) => `custom-show:${c.id}`),
    ...smartCollections.map((c) => `smart-collection:${c.uuid}`),
  ]);

  const items: ReactNode[] = [];
  if (automaticLabel) {
    items.push(
      <MenuItem key={Automatic} value={Automatic}>
        {automaticLabel}
      </MenuItem>,
    );
  }
  if (!known.has(selected) && selected !== Automatic) {
    // A saved choice the lists below no longer offer.
    items.push(
      <MenuItem key={selected} value={selected}>
        {t`Current choice`}
      </MenuItem>,
    );
  }
  if (matches.length > 0) {
    items.push(
      <ListSubheader key="matches">{t`Library matches`}</ListSubheader>,
      ...matches.map((m) => (
        <MenuItem key={targetKey(m.target)} value={targetKey(m.target)}>
          {m.year ? `${m.label} (${m.year})` : m.label}
          {m.target.type === 'movie' ? ` · ${t`movie`}` : ''}
        </MenuItem>
      )),
    );
  }
  if (smartCollections.length > 0) {
    items.push(
      <ListSubheader key="smart">{t`Smart collections`}</ListSubheader>,
      ...smartCollections.map((c) => (
        <MenuItem
          key={`smart-collection:${c.uuid}`}
          value={`smart-collection:${c.uuid}`}
        >
          {c.name}
        </MenuItem>
      )),
    );
  }
  if (customShows.length > 0) {
    items.push(
      <ListSubheader key="custom">{t`Custom shows`}</ListSubheader>,
      ...customShows.map((c) => (
        <MenuItem key={`custom-show:${c.id}`} value={`custom-show:${c.id}`}>
          {c.name}
        </MenuItem>
      )),
    );
  }
  items.push(
    <ListSubheader key="other">{t`Other`}</ListSubheader>,
    <MenuItem key="flex" value="flex">
      {t`Flex (filler or offline)`}
    </MenuItem>,
  );

  return (
    <TextField
      select
      size="small"
      fullWidth
      label={label}
      value={selected}
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value === Automatic) {
          onChange(undefined);
          return;
        }
        const target = parseTargetKey(e.target.value);
        if (target) {
          onChange(target);
        }
      }}
    >
      {items}
    </TextField>
  );
}
