import { useState } from 'react';
import { useMutation, useRepository } from '../data/RepositoryContext';
import type { NewDrop } from '../data/repository';
import type { DropDraft, DropSource, DropStatus, PurchaseLimitScope, Release } from '../types';
import { DiscogsLinker } from '../components/DiscogsLinker';
import { Button, Field, FormError, NumberInput, Panel, Select, TextInput, toLocalInput } from '../components/ui';

const EMPTY_RELEASE: Release = {
  artist: '', title: '', label: '', variant: '', pressingSize: null,
  releaseDate: new Date().toISOString().slice(0, 10), discogsReleaseId: null, discogsMasterId: null,
};

interface FormState {
  release: Release;
  retailPrice: number | null;
  storeName: string;
  storeUrl: string;
  dropTime: string;
  status: DropStatus;
  limitMax: number | null;
  limitScope: PurchaseLimitScope;
  limitEvidence: string | null;
  limitParsed: boolean;
}

function fromDraft(d: DropDraft | null): FormState {
  return {
    release: d?.release ?? EMPTY_RELEASE,
    retailPrice: d?.retailPrice ?? null,
    storeName: d?.storeName ?? '',
    storeUrl: d?.storeUrl ?? '',
    dropTime: toLocalInput(d?.dropTime ?? new Date().toISOString()),
    status: d?.status ?? 'upcoming',
    limitMax: d?.purchaseLimit?.max ?? null,
    limitScope: d?.purchaseLimit?.scope ?? 'customer',
    limitEvidence: d?.purchaseLimit?.evidence ?? null,
    limitParsed: d?.purchaseLimit?.source === 'parsed',
  };
}

/**
 * Add a drop by hand or from a store URL. With `lead`, it's a lead from a
 * registry source: attributed to it, and for announcement-only sources the
 * URL import is hidden entirely (those sites are never fetched).
 */
export function AddDropPanel({ onClose, lead }: { onClose: () => void; lead?: DropSource }) {
  const repo = useRepository();
  const noFetch = lead?.method === 'announcement_only';
  const [url, setUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<readonly string[]>([]);
  const [form, setForm] = useState<FormState | null>(() =>
    noFetch ? { ...fromDraft(null), storeName: lead.name.replace(/\s*\(.*\)\s*$/, '') } : null,
  );
  const save = useMutation((r, input: NewDrop) => r.createDrop(input));

  const doImport = async () => {
    setImporting(true);
    setImportError(null);
    try {
      const draft = await repo.importDrop(url.trim());
      setForm(fromDraft(draft));
      setWarnings(draft.warnings);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  };

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const setRel = <K extends keyof Release>(k: K, v: Release[K]) => setForm((f) => (f ? { ...f, release: { ...f.release, [k]: v } } : f));

  const submit = async () => {
    if (!form) return;
    if (form.retailPrice === null) return save.clearError();
    const sd = await save.run({
      release: form.release,
      retailPrice: form.retailPrice,
      storeName: form.storeName,
      storeUrl: form.storeUrl,
      dropTime: new Date(form.dropTime).toISOString(),
      status: form.status,
      purchaseLimit:
        form.limitMax !== null && form.limitMax >= 1
          ? { max: form.limitMax, scope: form.limitScope, source: form.limitParsed ? 'parsed' : 'manual', evidence: form.limitParsed ? form.limitEvidence : null }
          : null,
      leadSourceId: lead?.id ?? null,
    });
    if (sd) window.location.hash = `#/drops/${encodeURIComponent(sd.drop.id)}`;
  };

  const ready = form && form.release.artist && form.release.title && form.retailPrice !== null && form.storeName;

  return (
    <Panel title={lead ? `Add a lead · ${lead.name}` : 'Add a drop'} right={<Button kind="ghost" onClick={onClose}>close ✕</Button>}>
      <div className="space-y-3 p-3">
        {noFetch && (
          <p className="rounded-sm border border-line px-2 py-1.5 text-[12px] text-ink-2">
            {lead.name} is <strong>announcement-only</strong>: its pages are never fetched, not even to import one product. Enter what the
            announcement or press round-up says.
          </p>
        )}
        {!noFetch && <>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Store product URL" className="min-w-[260px] flex-1">
            <TextInput
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://store.example/products/artist-album-colour-vinyl"
              onKeyDown={(e) => e.key === 'Enter' && url.trim() && void doImport()}
            />
          </Field>
          <Button kind="primary" onClick={() => void doImport()} disabled={!url.trim() || importing}>
            {importing ? 'Reading page…' : 'Import'}
          </Button>
          <Button onClick={() => { setForm(fromDraft(null)); setWarnings([]); }}>Enter manually</Button>
        </div>
        <p className="text-[11px] text-muted">
          Reads the one product page you paste: price, availability, pressing size, and any “limit N per customer” rule. It
          never adds to a cart or buys anything.
        </p>
        <FormError error={importError} />
        </>}

        {form && (
          <div className="space-y-3 border-t border-line pt-3">
            {warnings.length > 0 && (
              <ul className="list-disc space-y-0.5 rounded-sm border border-warn/50 py-2 pl-7 pr-2 text-[12px] text-ink-2">
                {warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Artist"><TextInput value={form.release.artist} onChange={(e) => setRel('artist', e.target.value)} /></Field>
              <Field label="Title"><TextInput value={form.release.title} onChange={(e) => setRel('title', e.target.value)} /></Field>
              <Field label="Variant"><TextInput value={form.release.variant} onChange={(e) => setRel('variant', e.target.value)} placeholder="e.g. sea glass" /></Field>
              <Field label="Label"><TextInput value={form.release.label} onChange={(e) => setRel('label', e.target.value)} /></Field>
              <Field label="Pressing size" hint="blank = unannounced">
                <NumberInput value={form.release.pressingSize} onChange={(v) => setRel('pressingSize', v === null ? null : Math.round(v))} min={1} step="1" />
              </Field>
              <Field label="Retail price ($)"><NumberInput value={form.retailPrice} onChange={(v) => set('retailPrice', v)} min={0} /></Field>
              <Field label="Store"><TextInput value={form.storeName} onChange={(e) => set('storeName', e.target.value)} /></Field>
              <Field label="Store URL"><TextInput value={form.storeUrl} onChange={(e) => set('storeUrl', e.target.value)} /></Field>
              <Field label="Drop time (your local time)">
                <TextInput type="datetime-local" value={form.dropTime} onChange={(e) => set('dropTime', e.target.value)} />
              </Field>
              <Field label="Status">
                <Select<DropStatus>
                  value={form.status}
                  onChange={(v) => set('status', v)}
                  options={[{ value: 'upcoming', label: 'Upcoming' }, { value: 'live', label: 'Live' }, { value: 'sold-out', label: 'Sold out' }]}
                />
              </Field>
              <Field
                label="Purchase limit"
                hint={form.limitParsed && form.limitEvidence ? <>from the page: “{form.limitEvidence}”</> : 'blank = none found'}
              >
                <div className="flex gap-2">
                  <NumberInput value={form.limitMax} onChange={(v) => { set('limitMax', v === null ? null : Math.round(v)); set('limitParsed', false); }} min={1} step="1" ariaLabel="Max per buyer" />
                  <Select<PurchaseLimitScope>
                    ariaLabel="Limit applies per"
                    value={form.limitScope}
                    onChange={(v) => { set('limitScope', v); set('limitParsed', false); }}
                    options={[
                      { value: 'customer', label: 'per customer' }, { value: 'household', label: 'per household' },
                      { value: 'order', label: 'per order' }, { value: 'account', label: 'per account' },
                    ]}
                  />
                </div>
              </Field>
            </div>
            <Field label="Discogs album (for comparables)">
              <DiscogsLinker
                initialQuery={`${form.release.artist} ${form.release.title}`.trim()}
                current={{ masterId: form.release.discogsMasterId, releaseId: form.release.discogsReleaseId }}
                onLink={(l) => setForm((f) => (f ? { ...f, release: { ...f.release, discogsMasterId: l.masterId, discogsReleaseId: l.releaseId } } : f))}
              />
            </Field>
            <FormError error={save.error} />
            <div className="flex gap-2">
              <Button kind="primary" onClick={() => void submit()} disabled={!ready || save.busy}>
                {save.busy ? 'Saving & scoring…' : form.release.discogsMasterId || form.release.discogsReleaseId ? 'Save & score' : 'Save (unscored)'}
              </Button>
              <Button kind="ghost" onClick={onClose}>Cancel</Button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}
