'use client';

import type { FacetCounts } from '@mtg-lab/cards';
import { ChevronDownIcon } from 'lucide-react';
import { useState } from 'react';

import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { ColorSigil } from '@/components/codex/gem';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  COLOR_OPTIONS,
  DEFAULT_PARAMS,
  isFiltered,
  RARITY_OPTIONS,
  TYPE_OPTIONS,
  toggle,
} from '@/lib/catalogue-params';
import { pigmentVars } from '@/lib/identity';
import { cn } from '@/lib/utils';

interface FilterPanelProps {
  readonly facets: FacetCounts;
  /** How many cards the engine can simulate. Hides the switch while it is 0. */
  readonly simulatableCount: number;
}

/**
 * A section of the rail, headed by a bookmark tab sticking out of the panel's
 * edge (`codex-inventory.css`). `active` is how many of its filters are on; a
 * section with any carries the number and a set stone, so a glance down the
 * bookmarks says where the pool has been narrowed.
 */
function Section({
  title,
  active = 0,
  children,
}: {
  title: string;
  active?: number;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2.5">
      <h3 className="plaque codex-bookmark" data-active={active > 0 ? '' : undefined}>
        {title}
        {active > 0 && (
          <span className="codex-bookmark-count">
            {active}
            <span className="sr-only"> on</span>
          </span>
        )}
      </h3>
      {children}
    </section>
  );
}

function CheckboxRow({
  id,
  label,
  count,
  checked,
  onCheckedChange,
  disabled,
}: {
  id: string;
  label: string;
  count?: number;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled ?? false}
        onCheckedChange={(value) => {
          onCheckedChange(value === true);
        }}
      />
      <Label htmlFor={id} className="flex-1 justify-between text-sm">
        {label}
        {count !== undefined && (
          <span className="text-muted-foreground font-data text-xs">{count.toLocaleString()}</span>
        )}
      </Label>
    </div>
  );
}

/**
 * The mana value range, which only reports once you let go of it.
 *
 * Dragging a thumb is local state — pushing a URL for every step in between
 * would fill the history with ranges nobody asked to see — and `onValueCommit`
 * is the moment the reader has finished asking.
 */
function ManaValueRange({
  min,
  max,
  ceiling,
  onCommit,
}: {
  min: number;
  max: number;
  ceiling: number;
  onCommit: (min: number, max: number) => void;
}) {
  const [range, setRange] = useState<[number, number]>([min, max]);

  return (
    <div className="space-y-2.5 pt-1">
      <Slider
        value={range}
        min={0}
        max={ceiling}
        step={1}
        minStepsBetweenThumbs={0}
        aria-label="Mana value range"
        onValueChange={(value) => {
          setRange([value[0] ?? 0, value[1] ?? ceiling]);
        }}
        onValueCommit={(value) => {
          onCommit(value[0] ?? 0, value[1] ?? ceiling);
        }}
      />
      <p className="text-muted-foreground font-data text-xs">
        {range[0]} to {range[1] >= ceiling ? `${String(ceiling)}+` : range[1]}
      </p>
    </div>
  );
}

/** `removal-creature` → `Removal creature`: a tag slug, read aloud. */
function roleLabel(role: string): string {
  const words = role.replaceAll('-', ' ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** A facet list, as something to look a count up in. */
function countsOf(facets: readonly { value: string; cards: number }[]): Map<string, number> {
  return new Map(facets.map((facet) => [facet.value, facet.cards]));
}

/**
 * Everything you can narrow the pool by, in one rail.
 *
 * Colour identity is a pill per colour: the colour's gem sigil (a torn chip of
 * pigment for colourless, which has no gem), its **name**, and its count.
 * The name is not decoration — it is what makes the filter work for someone who
 * cannot separate cinnabar from bruised plum, and it is why pressing a pill can
 * safely mean "fill it with that pigment".
 *
 * The counts next to each option are of the whole pool, not of the current
 * filter: they are there to teach you what Standard contains — 1,950 creatures,
 * 21 planeswalkers — and numbers that shifted under every click would be noise
 * instead. Nothing here submits; each control rewrites the URL.
 */
export function FilterPanel({ facets, simulatableCount }: FilterPanelProps) {
  const { params, update } = useCatalogueParams();
  const ceiling = Math.max(1, facets.manaValueMax);
  const [open, setOpen] = useState(false);

  const colorCounts = countsOf(facets.colors);
  const typeCounts = countsOf(facets.types);
  const rarityCounts = countsOf(facets.rarities);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        {/* On a narrow screen the rail sits above the grid, and eight sections
            of it would be a wall to scroll past before reaching a card. The
            heading is that screen's way back out; on a wide one the rail is
            beside the grid and there is nothing to collapse. */}
        <Button
          variant="ghost"
          size="sm"
          className="text-foreground -ml-2 lg:pointer-events-none"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          Filters
          <ChevronDownIcon
            className={cn('size-4 transition-transform lg:hidden', open && 'rotate-180')}
          />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!isFiltered(params)}
          onClick={() => {
            update({ ...DEFAULT_PARAMS, card: params.card, ranks: params.ranks });
          }}
        >
          Clear
        </Button>
      </div>

      <div className={cn('space-y-5 lg:block', open ? 'block' : 'hidden')}>
        <Section title="Colour identity" active={params.colors.length}>
          <ToggleGroup
            type="multiple"
            variant="identity"
            size="sm"
            value={[...params.colors]}
            onValueChange={(colors) => {
              update({
                colors: COLOR_OPTIONS.map((option) => option.code).filter((code) =>
                  colors.includes(code),
                ),
              });
            }}
          >
            {COLOR_OPTIONS.map((option) => (
              <ToggleGroupItem
                key={option.code}
                value={option.code}
                style={pigmentVars(option.code)}
                className="pl-1.5"
              >
                <ColorSigil color={option.code} className="[--gem-size:1.15rem]" />
                {option.label}
                <span className="font-data text-[10px] opacity-75">
                  {(colorCounts.get(option.code) ?? 0).toLocaleString()}
                </span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Section>

        <Section
          title="Mana value"
          active={params.manaValueMin !== null || params.manaValueMax !== null ? 1 : 0}
        >
          <ManaValueRange
            // Remounting on a URL change is how the thumbs follow Back, Clear and
            // a pasted link without an effect that copies props into state.
            key={`${String(params.manaValueMin)}-${String(params.manaValueMax)}`}
            min={params.manaValueMin ?? 0}
            max={params.manaValueMax ?? ceiling}
            ceiling={ceiling}
            onCommit={(min, max) => {
              update({
                manaValueMin: min === 0 ? null : min,
                manaValueMax: max >= ceiling ? null : max,
              });
            }}
          />
        </Section>

        <Section title="Type" active={params.types.length}>
          <div className="space-y-1.5">
            {TYPE_OPTIONS.filter((type) => (typeCounts.get(type) ?? 0) > 0).map((type) => (
              <CheckboxRow
                key={type}
                id={`type-${type}`}
                label={type}
                count={typeCounts.get(type) ?? 0}
                checked={params.types.includes(type)}
                onCheckedChange={() => {
                  update({ types: toggle(params.types, type) });
                }}
              />
            ))}
          </div>
        </Section>

        <Section title="Wildcard rarity" active={params.rarities.length}>
          <div className="space-y-1.5">
            {RARITY_OPTIONS.map((option) => (
              <CheckboxRow
                key={option.code}
                id={`rarity-${option.code}`}
                label={option.label}
                count={rarityCounts.get(option.code) ?? 0}
                checked={params.rarities.includes(option.code)}
                onCheckedChange={() => {
                  update({ rarities: toggle(params.rarities, option.code) });
                }}
              />
            ))}
          </div>
        </Section>

        {/* Only once `cards tag` has run: a section of options that all match
            nothing would be a filter that silently empties the grid. */}
        {facets.roles.length > 0 && (
          <Section title="Role" active={params.roles.length}>
            <div className="space-y-1.5">
              {facets.roles.map((role) => (
                <CheckboxRow
                  key={role.value}
                  id={`role-${role.value}`}
                  label={roleLabel(role.value)}
                  count={role.cards}
                  checked={params.roles.includes(role.value)}
                  onCheckedChange={() => {
                    update({ roles: toggle(params.roles, role.value) });
                  }}
                />
              ))}
            </div>
          </Section>
        )}

        <Section title="Pool" active={Number(params.ownedOnly) + Number(params.simulatableOnly)}>
          <div className="space-y-1.5">
            <CheckboxRow
              id="standard-only"
              label="Standard legal"
              count={facets.standard}
              checked={params.standardOnly}
              onCheckedChange={(checked) => {
                update({ standardOnly: checked });
              }}
            />
            <CheckboxRow
              id="owned-only"
              label={facets.owned === 0 ? 'In my collection (none imported)' : 'In my collection'}
              {...(facets.owned > 0 ? { count: facets.owned } : {})}
              disabled={facets.owned === 0}
              checked={params.ownedOnly}
              onCheckedChange={(checked) => {
                update({ ownedOnly: checked });
              }}
            />
            {simulatableCount > 0 && (
              <CheckboxRow
                id="simulatable-only"
                label="Engine can simulate"
                count={simulatableCount}
                checked={params.simulatableOnly}
                onCheckedChange={(checked) => {
                  update({ simulatableOnly: checked });
                }}
              />
            )}
          </div>
        </Section>
      </div>
    </div>
  );
}
