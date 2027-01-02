import { useMemo } from 'react';

import { inputClass, labelClass } from '../../../core/components/Modal';
import {
  hintClass,
  NumberField,
  Segmented,
  sectionTitleClass,
  Toggle,
} from '../../../core/components/settingsControls';
import type { AppSettings } from '../../../core/hooks/useSettings';
import {
  DATE_PRESETS,
  dateFormatter,
  type DateDisplaySettings,
  type DatePreset,
  type DateTimeZone,
} from '../../../core/lib/dateFormat';
import { fontStack } from '../../../core/lib/fonts';
import { NUMBER_PRESETS, numberFormatter, type NumberPreset } from '../../../core/lib/numberFormat';
import {
  LIMITS,
  ROW_DENSITY_PADDING,
  rowDensityOf,
  TAB_SIZE_OPTIONS,
  type LetterCase,
  type RowDensity,
} from '../../../core/lib/settings';
import type { SettingsSectionProps } from '../../../core/workbench/types';
import SnippetsSettings from '../components/SnippetsSettings';
import { formatSql } from '../lib/sqlFormat';

const FORMAT_SAMPLE =
  "select c.id, c.name, count(o.id) as orders, cast(sum(o.total) as decimal(12,2)) total from customers c left join orders o on o.customer_id=c.id and o.status<>'cancelled' where c.city in ('London','Paris') or c.vip=true group by c.id, c.name having count(o.id)>3 order by total desc; update customers set vip=true where id=42;";

const CASE_OPTIONS: Array<[LetterCase, string]> = [
  ['upper', 'UPPER'],
  ['lower', 'lower'],
  ['preserve', 'As typed'],
];

/** Setters of the settings groups the pages edit. */
function useSetters(update: SettingsSectionProps['update']) {
  return {
    set: (patch: Partial<AppSettings>) => update(patch),
    setEditor: (patch: Partial<AppSettings['editor']>) =>
      update((previous) => ({ editor: { ...previous.editor, ...patch } })),
    setResults: (patch: Partial<AppSettings['results']>) =>
      update((previous) => ({ results: { ...previous.results, ...patch } })),
    setFormat: (patch: Partial<AppSettings['format']>) =>
      update((previous) => ({ format: { ...previous.format, ...patch } })),
  };
}

export function EditorSection({ draft, update }: SettingsSectionProps) {
  const { setEditor } = useSetters(update);
  return (
    <>
      <h3 className={sectionTitleClass}>Query editor</h3>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelClass} htmlFor="setting-line-height">
            Line height
          </label>
          <NumberField
            id="setting-line-height"
            value={draft.editor.lineHeight}
            onChange={(lineHeight) => setEditor({ lineHeight })}
            min={LIMITS.lineHeight[0]}
            max={LIMITS.lineHeight[1]}
            step={0.1}
          />
        </div>
        <div>
          <span className={labelClass}>Tab size</span>
          <Segmented
            label="Tab size"
            value={draft.editor.tabSize}
            onChange={(tabSize) => setEditor({ tabSize })}
            options={TAB_SIZE_OPTIONS.map((size) => [size, `${size} spaces`])}
          />
        </div>
      </div>
      <p className={hintClass}>The editor font and size are set under Fonts.</p>

      <div className="divide-y divide-(--c-252a33)">
        <Toggle
          label="Autocomplete while typing"
          hint="Show table and column suggestions as you type. When off, press Ctrl+Space."
          checked={draft.editor.autocompleteOnTyping}
          onChange={(autocompleteOnTyping) => setEditor({ autocompleteOnTyping })}
        />
        <Toggle
          label="Word wrap"
          hint="Wrap long lines instead of scrolling horizontally."
          checked={draft.editor.wordWrap}
          onChange={(wordWrap) => setEditor({ wordWrap })}
        />
        <Toggle
          label="Line numbers"
          checked={draft.editor.lineNumbers}
          onChange={(lineNumbers) => setEditor({ lineNumbers })}
        />
        <Toggle
          label="Highlight the current line"
          checked={draft.editor.highlightActiveLine}
          onChange={(highlightActiveLine) => setEditor({ highlightActiveLine })}
        />
        <Toggle
          label="Font ligatures"
          hint="Combine symbols such as != and => in fonts that support it (Fira Code, JetBrains Mono, Cascadia Code)."
          checked={draft.editor.ligatures}
          onChange={(ligatures) => setEditor({ ligatures })}
        />
      </div>
    </>
  );
}

export function FormatSection({ draft, update }: SettingsSectionProps) {
  const { setFormat } = useSetters(update);
  const formatPreview = useMemo(() => {
    try {
      return formatSql(FORMAT_SAMPLE, null, draft.format, draft.editor.tabSize);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }, [draft.format, draft.editor.tabSize]);
  return (
    <>
      <div>
        <h3 className={sectionTitleClass}>Formatting</h3>
        <p className={hintClass}>
          Used by Format Document / Format Selection (Shift+Alt+F or the editor's right-click menu).
          Indentation follows the editor tab size ({draft.editor.tabSize} spaces).
        </p>
      </div>

      <div className="grid grid-cols-3 gap-4">
        {(
          [
            ['keywordCase', 'Keywords'],
            ['functionCase', 'Functions'],
            ['dataTypeCase', 'Data types'],
          ] as const
        ).map(([key, label]) => (
          <div key={key}>
            <span className={labelClass}>{label}</span>
            <select
              aria-label={label}
              value={draft.format[key]}
              onChange={(event) => setFormat({ [key]: event.target.value as LetterCase })}
              className={inputClass}
            >
              {CASE_OPTIONS.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <div>
        <span className={labelClass}>Layout</span>
        <Segmented
          label="Layout"
          value={draft.format.indentStyle}
          onChange={(indentStyle) => setFormat({ indentStyle })}
          options={[
            ['standard', 'Standard'],
            ['tabularLeft', 'Aligned left'],
            ['tabularRight', 'Aligned right'],
          ]}
        />
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div>
          <span className={labelClass}>AND / OR</span>
          <Segmented
            label="AND / OR position"
            value={draft.format.logicalOperatorNewline}
            onChange={(logicalOperatorNewline) => setFormat({ logicalOperatorNewline })}
            options={[
              ['before', 'Line start'],
              ['after', 'Line end'],
            ]}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="setting-expression-width">
            Inline up to
          </label>
          <NumberField
            id="setting-expression-width"
            value={draft.format.expressionWidth}
            onChange={(expressionWidth) => setFormat({ expressionWidth })}
            min={LIMITS.expressionWidth[0]}
            max={LIMITS.expressionWidth[1]}
            suffix="chars"
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="setting-lines-between">
            Blank lines between statements
          </label>
          <NumberField
            id="setting-lines-between"
            value={draft.format.linesBetweenQueries}
            onChange={(linesBetweenQueries) => setFormat({ linesBetweenQueries })}
            min={LIMITS.linesBetweenQueries[0]}
            max={LIMITS.linesBetweenQueries[1]}
          />
        </div>
      </div>

      <div className="divide-y divide-(--c-252a33)">
        <Toggle
          label="Dense operators"
          hint="Write a=b instead of a = b."
          checked={draft.format.denseOperators}
          onChange={(denseOperators) => setFormat({ denseOperators })}
        />
        <Toggle
          label="Semicolon on its own line"
          checked={draft.format.newlineBeforeSemicolon}
          onChange={(newlineBeforeSemicolon) => setFormat({ newlineBeforeSemicolon })}
        />
      </div>

      <div>
        <span className={labelClass}>Preview</span>
        <pre
          className="max-h-64 overflow-auto rounded-md border border-(--c-343a46) bg-(--c-111318) p-3 text-(--c-d5d8df)"
          style={{
            fontFamily: fontStack(draft.fonts.editor, 'editor'),
            fontSize: Math.min(draft.editor.fontSize, 14),
            tabSize: draft.editor.tabSize,
          }}
        >
          {formatPreview}
        </pre>
      </div>
    </>
  );
}

export function SnippetsSection({ draft, update }: SettingsSectionProps) {
  const { set } = useSetters(update);
  return <SnippetsSettings value={draft.snippets} onChange={(snippets) => set({ snippets })} />;
}

export function ResultsSection({ draft, update }: SettingsSectionProps) {
  const { set, setResults } = useSetters(update);
  return (
    <>
      <h3 className={sectionTitleClass}>Results</h3>
      <div>
        <span className={labelClass}>Row density</span>
        <Segmented<RowDensity>
          label="Row density"
          value={rowDensityOf(draft.results.padding)}
          onChange={(density) => setResults({ padding: { ...ROW_DENSITY_PADDING[density] } })}
          options={[
            ['compact', 'Compact'],
            ['normal', 'Normal'],
            ['comfortable', 'Comfortable'],
          ]}
        />
        <p className={hintClass}>Presets for the cell padding below.</p>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div>
          <label className={labelClass} htmlFor="setting-result-font-size">
            Font size
          </label>
          <NumberField
            id="setting-result-font-size"
            value={draft.results.fontSize}
            onChange={(fontSize) => setResults({ fontSize })}
            min={LIMITS.resultFontSize[0]}
            max={LIMITS.resultFontSize[1]}
            suffix="px"
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="setting-cell-padding-y">
            Cell padding, vertical
          </label>
          <NumberField
            id="setting-cell-padding-y"
            value={draft.results.padding.vertical}
            onChange={(vertical) => setResults({ padding: { ...draft.results.padding, vertical } })}
            min={LIMITS.cellPaddingVertical[0]}
            max={LIMITS.cellPaddingVertical[1]}
            suffix="px"
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="setting-cell-padding-x">
            Cell padding, horizontal
          </label>
          <NumberField
            id="setting-cell-padding-x"
            value={draft.results.padding.horizontal}
            onChange={(horizontal) => setResults({ padding: { ...draft.results.padding, horizontal } })}
            min={LIMITS.cellPaddingHorizontal[0]}
            max={LIMITS.cellPaddingHorizontal[1]}
            suffix="px"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelClass} htmlFor="setting-null-text">
            Show NULL as
          </label>
          <input
            id="setting-null-text"
            value={draft.results.nullText}
            maxLength={20}
            onChange={(event) => setResults({ nullText: event.target.value })}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="setting-page-size">
            Data viewer page size
          </label>
          <NumberField
            id="setting-page-size"
            value={draft.pageSize}
            onChange={(pageSize) => set({ pageSize })}
            min={LIMITS.pageSize[0]}
            max={LIMITS.pageSize[1]}
            suffix="rows"
          />
        </div>
      </div>
      <p className={hintClass}>The result grid font is set under Fonts.</p>

      <DateSettings
        value={draft.results.dates}
        onChange={(patch) => setResults({ dates: { ...draft.results.dates, ...patch } })}
      />
      <NumberSettings value={draft.results.numbers} onChange={(numbers) => setResults({ numbers })} />
    </>
  );
}

export function ExecutionSection({ draft, update }: SettingsSectionProps) {
  const { set } = useSetters(update);
  return (
    <>
      <h3 className={sectionTitleClass}>Execution</h3>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelClass} htmlFor="setting-max-rows">
            Query result row limit
          </label>
          <NumberField
            id="setting-max-rows"
            value={draft.maxRows}
            onChange={(maxRows) => set({ maxRows })}
            min={LIMITS.maxRows[0]}
            max={LIMITS.maxRows[1]}
            className="w-32"
            suffix="rows"
          />
          <p className={hintClass}>Results from the SQL editor are cut off after this many rows.</p>
        </div>
        <div>
          <label className={labelClass} htmlFor="setting-timeout">
            Query timeout
          </label>
          <NumberField
            id="setting-timeout"
            value={draft.timeoutSeconds}
            onChange={(timeoutSeconds) => set({ timeoutSeconds })}
            min={LIMITS.timeoutSeconds[0]}
            max={LIMITS.timeoutSeconds[1]}
            suffix="seconds"
          />
          <p className={hintClass}>PostgreSQL and MySQL only. SQLite queries cannot be interrupted.</p>
        </div>
      </div>

      <Toggle
        label="Confirm risky statements"
        hint="Ask before running UPDATE or DELETE without WHERE, DROP, TRUNCATE and ALTER … DROP."
        checked={draft.confirmDangerousQueries}
        onChange={(confirmDangerousQueries) => set({ confirmDangerousQueries })}
      />

      <div>
        <span className={labelClass}>Confirm UPDATE / DELETE with affected row count</span>
        <Segmented
          label="Confirm data changes"
          value={draft.confirmDataChanges}
          onChange={(confirmDataChanges) => set({ confirmDataChanges })}
          options={[
            ['never', 'Never'],
            ['production', 'On production'],
            ['always', 'Always'],
          ]}
        />
        <p className={hintClass}>
          Before an UPDATE or DELETE runs, the rows it would change are counted and shown for
          confirmation. Risky statements on production are always confirmed.
        </p>
      </div>

      <div>
        <span className={labelClass}>When a statement in a script fails</span>
        <Segmented
          label="When a statement in a script fails"
          value={draft.scriptOnError}
          onChange={(scriptOnError) => set({ scriptOnError })}
          options={[
            ['stop', 'Stop'],
            ['continue', 'Continue'],
          ]}
        />
        <p className={hintClass}>
          Scripts run statement by statement; each one is marked in the editor gutter. In Auto
          commit mode statements that already succeeded stay committed.
        </p>
      </div>

      <Toggle
        label="Ask for query parameters"
        hint="Queries with :name or ? placeholders open a dialog for the values (? is not used on PostgreSQL, where it is a JSON operator)."
        checked={draft.queryParameters}
        onChange={(queryParameters) => set({ queryParameters })}
      />

      <div>
        <span className={labelClass}>Transactions in new query tabs</span>
        <Segmented
          label="Default transaction mode"
          value={draft.transactionMode}
          onChange={(transactionMode) => set({ transactionMode })}
          options={[
            ['auto', 'Auto-commit'],
            ['production', 'Manual on production'],
            ['manual', 'Always manual'],
          ]}
        />
        <p className={hintClass}>
          Manual commit keeps changes in an open transaction until you press Commit. Each tab can
          still be switched. Uncommitted changes are rolled back after 60 minutes idle.
        </p>
      </div>
    </>
  );
}

const NUMBER_SAMPLES = ['63200000', '-1234567.50'];

function NumberSettings({ value, onChange }: { value: NumberPreset; onChange: (value: NumberPreset) => void }) {
  const format = useMemo(() => numberFormatter(value), [value]);
  return (
    <div className="space-y-3 border-t border-(--c-2b303b) pt-4">
      <h4 className="text-xs font-semibold text-(--c-d1d5db)">Numbers</h4>
      <div className="grid grid-cols-2 items-end gap-4">
        <div>
          <label className={labelClass} htmlFor="setting-number-preset">
            Display format
          </label>
          <select id="setting-number-preset" value={value} onChange={(event) => onChange(event.target.value as NumberPreset)} className={inputClass}>
            {NUMBER_PRESETS.map((item) => (
              <option key={item.preset} value={item.preset}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <p className="rounded-md border border-(--c-2b303b) bg-(--c-171b24) px-3 py-2 text-right font-mono text-xs leading-5 text-(--c-d5d8df)">
          {NUMBER_SAMPLES.map((sample) => (
            <span key={sample} className="block">
              {format(sample) ?? sample}
            </span>
          ))}
        </p>
      </div>
      <p className={hintClass}>
        Keys, years and columns named “id” or ending in “_id” have no separators. As with dates, copying, exporting and editing keep the database value, and a number is found in the results with or without separators.
      </p>
    </div>
  );
}

/** Sample values: date only, date-time without time zone, and an instant (timestamptz). */
const DATE_SAMPLES: Array<[string, string]> = [
  ['date', '2024-05-06'],
  ['timestamp', '2024-05-06 14:30:05.120'],
  ['timestamptz', '2024-05-06T11:30:05Z'],
];

function DateSettings({
  value,
  onChange,
}: {
  value: DateDisplaySettings;
  onChange: (patch: Partial<DateDisplaySettings>) => void;
}) {
  const format = useMemo(() => dateFormatter(value), [value]);
  const selectClass =
    'w-full rounded-md border border-(--c-343a46) bg-(--c-171b24) px-3 py-2 text-sm text-(--c-d5d8df) outline-none focus:border-blue-500';

  return (
    <div className="space-y-3 border-t border-(--c-2b303b) pt-4">
      <h4 className="text-xs font-semibold text-(--c-d1d5db)">Dates and times</h4>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelClass} htmlFor="setting-date-preset">
            Display format
          </label>
          <select
            id="setting-date-preset"
            value={value.preset}
            onChange={(event) => onChange({ preset: event.target.value as DatePreset })}
            className={selectClass}
          >
            {DATE_PRESETS.map((item) => (
              <option key={item.preset} value={item.preset}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <span className={labelClass}>Values with a time zone</span>
          <Segmented<DateTimeZone>
            label="Time zone"
            value={value.timeZone}
            onChange={(timeZone) => onChange({ timeZone })}
            options={[
              ['local', 'Local time'],
              ['utc', 'UTC'],
            ]}
          />
        </div>
      </div>

      {value.preset === 'custom' && (
        <>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass} htmlFor="setting-date-custom">
                Date
              </label>
              <input
                id="setting-date-custom"
                value={value.customDate}
                maxLength={80}
                placeholder="dd.MM.yyyy"
                onChange={(event) => onChange({ customDate: event.target.value })}
                className={`${inputClass} font-mono`}
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="setting-datetime-custom">
                Date and time
              </label>
              <input
                id="setting-datetime-custom"
                value={value.customDateTime}
                maxLength={80}
                placeholder="dd.MM.yyyy HH:mm:ss"
                onChange={(event) => onChange({ customDateTime: event.target.value })}
                className={`${inputClass} font-mono`}
              />
            </div>
          </div>
          <p className={hintClass}>
            <span className="font-mono">yyyy yy</span> year · <span className="font-mono">MMMM MMM MM M</span> month ·{' '}
            <span className="font-mono">dd d</span> day · <span className="font-mono">EEEE EEE</span> weekday ·{' '}
            <span className="font-mono">HH H</span> 24-hour · <span className="font-mono">hh h</span> 12-hour ·{' '}
            <span className="font-mono">a</span> AM/PM · <span className="font-mono">mm</span> minutes ·{' '}
            <span className="font-mono">ss</span> seconds · <span className="font-mono">SSS</span> milliseconds ·{' '}
            <span className="font-mono">XXX</span> UTC offset · <span className="font-mono">'text'</span> literal ·{' '}
            <span className="font-mono">[.SSS]</span> only when not zero
          </p>
        </>
      )}

      <div className="rounded-md border border-(--c-2b303b) bg-(--c-171b24) px-3 py-2 text-xs">
        {DATE_SAMPLES.map(([type, sample]) => (
          <div key={type} className="flex gap-3 py-0.5">
            <span className="w-24 shrink-0 text-(--c-737d8d)">{type}</span>
            <span className="font-mono text-(--c-d5d8df)">{format(sample) ?? sample}</span>
          </div>
        ))}
      </div>
      <p className={hintClass}>
        Only the result grids change: copying, exporting and editing keep the database value, and hovering a cell shows
        it. Time zone conversion applies to values that carry one (e.g. PostgreSQL timestamptz, SQL Server
        datetimeoffset); dates without a time zone are shown as stored.
      </p>
    </div>
  );
}
