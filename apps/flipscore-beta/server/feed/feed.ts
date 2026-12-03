/**
 * The shared drops feed: what the publisher (your local server, running the
 * drop monitor) sends, and how the web version takes it in.
 *
 * Runs on Node and in the browser (no Node imports).
 */

import type { Drop, FeedDrop, FeedRow, Prediction } from '../../src/types';
import type { Store } from '../store';

/** What gets published for one drop: the drop, its whole score history, and why it's unscored. */
export function feedPayload(store: Store, drop: Drop): FeedDrop {
  const predictions = store.predictionsForDrop(drop.id);
  return {
    drop,
    predictions,
    unscoredReason: predictions.length ? null : (store.scoreError(drop.id) ?? 'Not scored yet.'),
  };
}

export function feedRow(store: Store, drop: Drop, nowIso: string): FeedRow {
  return {
    id: drop.id,
    updated_at: nowIso,
    detected_at: drop.source?.detectedAt ?? drop.dropTime ?? null,
    payload: feedPayload(store, drop),
  };
}

export interface IngestReport {
  drops: number;
  newPredictions: number;
  newOutcomes: number;
  skipped: number;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function looksLikeDrop(d: unknown, id: string): d is Drop {
  return isObj(d) && d.id === id && isObj(d.release) && typeof d.retailPrice === 'number' && typeof d.storeUrl === 'string';
}

function looksLikePrediction(p: unknown, dropId: string): p is Prediction {
  return isObj(p) && typeof p.id === 'string' && p.dropId === dropId && typeof p.predictedAt === 'string' && isObj(p.score);
}

/**
 * Take feed rows into the local store. The drop is replaced with the feed's
 * copy (the feed is the source of truth for drops it carries). Predictions are
 * immutable, so only new ones are added, and an outcome is appended only where
 * this store doesn't have one yet. Malformed rows are skipped, not trusted.
 */
export function ingestFeed(store: Store, rows: readonly FeedRow[]): IngestReport {
  const report: IngestReport = { drops: 0, newPredictions: 0, newOutcomes: 0, skipped: 0 };
  store.transaction(() => {
    for (const row of rows) {
      const p = row?.payload;
      if (!isObj(p) || typeof row.id !== 'string' || !looksLikeDrop(p.drop, row.id)) {
        report.skipped++;
        continue;
      }
      store.saveDrop(p.drop);
      report.drops++;
      const preds = Array.isArray(p.predictions) ? p.predictions.filter((x) => looksLikePrediction(x, row.id)) : [];
      for (const pred of preds) {
        const existing = store.getPrediction(pred.id);
        if (!existing) {
          const { outcome: _outcome, ...body } = pred;
          store.insertPrediction(body);
          report.newPredictions++;
        }
        if (pred.outcome && !existing?.outcome) {
          store.appendOutcome(pred.id, pred.outcome);
          report.newOutcomes++;
        }
      }
      if (!store.latestPredictionForDrop(row.id)) {
        store.setScoreError(row.id, typeof p.unscoredReason === 'string' ? p.unscoredReason : 'Not scored yet.');
      }
    }
  });
  return report;
}
