// TA5: Versioned, alphaTab-independent JSON export & hash-checked import for tab alignment maps.

export const ALIGNMENT_SCHEMA_VERSION = 1;

export function serializeAlignmentMap({
  project = null,
  scoreInfo = null,
  selectedTrackIndices = [],
  beatGridRaw = null,
  dtwResult = null,
  candidateIndex = 0,
  syncPoints = [],
  corrections = {},
} = {}) {
  const candidate = dtwResult?.candidates?.[candidateIndex] ?? null;
  return {
    schema: 'fretwork.tab-alignment',
    version: ALIGNMENT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    source: {
      projectId: project?.id ?? null,
      projectName: project?.name ?? '',
      rangeStartSec: beatGridRaw?.rangeStartSec ?? 0,
      rangeEndSec: beatGridRaw?.rangeEndSec ?? 0,
      mode: beatGridRaw?.mode ?? 'manual',
      sourceIds: beatGridRaw?.sourceIds ?? [],
    },
    score: {
      fileName: scoreInfo?.fileName ?? '',
      title: scoreInfo?.title ?? '',
      sha256: scoreInfo?.sha256 ?? '',
      barCount: scoreInfo?.barCount ?? 0,
      alphaTabVersion: '1.9.0',
      visibleTrackIndices: [...selectedTrackIndices],
    },
    grid: beatGridRaw
      ? {
        backend: beatGridRaw.backend,
        model: beatGridRaw.model,
        offsetSec: beatGridRaw.offsetSec,
        beatsSec: beatGridRaw.beatsSec,
        downbeatsSec: beatGridRaw.downbeatsSec,
      }
      : null,
    alignment: candidate
      ? {
        method: 'subsequence-dtw-beat-refined',
        startBar: candidate.startBar,
        startOccurence: candidate.startOccurence,
        endBar: candidate.endBar,
        quality: candidate.quality,
        ambiguous: Boolean(dtwResult?.ambiguous),
        margin: dtwResult?.margin ?? null,
      }
      : {method: beatGridRaw ? 'beat-this-grid' : 'manual'},
    corrections: {...corrections},
    syncPoints: (syncPoints ?? []).map((pt) => ({
      barIndex: pt.barIndex,
      barPosition: pt.barPosition,
      barOccurence: pt.barOccurence,
      audioSec: Number((pt.millisecondOffset / 1000).toFixed(4)),
    })),
  };
}

export function deserializeAlignmentMap(jsonText, {expectedScoreSha256 = ''} = {}) {
  let data;
  try {
    data = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
  } catch (error) {
    return {valid: false, error: `JSON invalide : ${error.message}`};
  }
  if (!data || data.schema !== 'fretwork.tab-alignment' || data.version !== ALIGNMENT_SCHEMA_VERSION) {
    return {valid: false, error: 'Format de fichier d’alignement non reconnu (version attendue : 1).'};
  }
  if (expectedScoreSha256 && data.score?.sha256 && data.score.sha256 !== expectedScoreSha256) {
    return {
      valid: false,
      error: `Ce fichier d’alignement correspond à une autre partition (« ${data.score.fileName || 'inconnue'} »). Rechargez le fichier Guitar Pro correspondant.`,
    };
  }
  if (!Array.isArray(data.syncPoints) || !data.syncPoints.length) {
    return {valid: false, error: 'Aucun point de synchronisation dans ce fichier JSON.'};
  }

  const flatSyncPoints = [];
  let lastMs = -1;
  for (const pt of data.syncPoints) {
    const barIndex = Number(pt?.barIndex);
    const barPosition = Number(pt?.barPosition ?? 0);
    const barOccurence = Number(pt?.barOccurence ?? 0);
    const audioSec = Number(pt?.audioSec);
    if (!Number.isInteger(barIndex) || barIndex < 0 || !Number.isFinite(barPosition) || barPosition < 0 || barPosition >= 1 || !Number.isInteger(barOccurence) || barOccurence < 0 || !Number.isFinite(audioSec) || audioSec < 0) {
      return {valid: false, error: 'Point de synchronisation invalide dans le fichier JSON.'};
    }
    const ms = Math.round(audioSec * 1000);
    if (ms <= lastMs) continue;
    lastMs = ms;
    flatSyncPoints.push({barIndex, barPosition, barOccurence, millisecondOffset: ms});
  }

  if (!flatSyncPoints.length) {
    return {valid: false, error: 'Aucun point de synchronisation croissant exploitable.'};
  }

  return {
    valid: true,
    error: '',
    data,
    syncPoints: flatSyncPoints,
  };
}
