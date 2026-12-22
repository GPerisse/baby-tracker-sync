import { describe, expect, it } from 'vitest';
import {
  describeConflictPayload,
  extractConflictChildId,
  formatConflictReasonLabel,
  formatSyncStatusLabel,
} from '@/features/sync/syncFormatters';
import { toCanonicalMl } from '@/features/units/volume';

describe('Sync status and conflict payload formatters', () => {
  it('orders formatSyncStatusLabel priorities: conflict > syncing pending > pending > offline > syncing > synced', () => {
    // Priority 1: open conflicts win over pending items and offline state
    expect(
      formatSyncStatusLabel({
        state: 'offline',
        pendingCount: 4,
        openConflictCount: 1,
        lastSyncAt: '2026-12-21T06:00:00.000Z',
        timeZone: 'America/Sao_Paulo',
      }),
    ).toEqual({
      tone: 'conflict',
      text: '1 conflito para resolver',
      actionLabel: 'Resolver',
    });

    expect(
      formatSyncStatusLabel({
        state: 'idle',
        pendingCount: 0,
        openConflictCount: 3,
        lastSyncAt: null,
      }),
    ).toEqual({
      tone: 'conflict',
      text: '3 conflitos para resolver',
      actionLabel: 'Resolver',
    });

    // Priority 2: syncing with pending items
    expect(
      formatSyncStatusLabel({
        state: 'syncing',
        pendingCount: 2,
        openConflictCount: 0,
        lastSyncAt: null,
      }),
    ).toEqual({
      tone: 'syncing',
      text: 'Sincronizando 2 pendências…',
    });

    // Priority 3: pending offline vs pending ready to send
    expect(
      formatSyncStatusLabel({
        state: 'offline',
        pendingCount: 1,
        openConflictCount: 0,
        lastSyncAt: null,
      }),
    ).toEqual({
      tone: 'pending',
      text: '1 registro pendente · Offline',
      actionLabel: 'Enviar',
    });

    expect(
      formatSyncStatusLabel({
        state: 'idle',
        pendingCount: 2,
        openConflictCount: 0,
        lastSyncAt: null,
      }),
    ).toEqual({
      tone: 'pending',
      text: '2 registros pendentes · Toque para enviar',
      actionLabel: 'Enviar',
    });

    // Priority 4: offline without pending items
    expect(
      formatSyncStatusLabel({
        state: 'offline',
        pendingCount: 0,
        openConflictCount: 0,
        lastSyncAt: '2026-12-21T06:00:00.000Z',
      }),
    ).toEqual({
      tone: 'offline',
      text: 'Sem internet · Salvo neste celular',
      actionLabel: 'Tentar',
    });

    // Priority 5: syncing without pending items (pulling)
    expect(
      formatSyncStatusLabel({
        state: 'syncing',
        pendingCount: 0,
        openConflictCount: 0,
        lastSyncAt: null,
      }),
    ).toEqual({
      tone: 'syncing',
      text: 'Sincronizando…',
    });

    // Priority 6: synced with formatted local clock time (06:30 UTC -> 03:30 in America/Sao_Paulo)
    const syncedWithClock = formatSyncStatusLabel({
      state: 'idle',
      pendingCount: 0,
      openConflictCount: 0,
      lastSyncAt: '2026-12-21T06:30:00.000Z',
      timeZone: 'America/Sao_Paulo',
    });
    expect(syncedWithClock.tone).toBe('synced');
    expect(syncedWithClock.text).toBe('Sincronizado às 03:30');

    expect(
      formatSyncStatusLabel({
        state: 'idle',
        pendingCount: 0,
        openConflictCount: 0,
        lastSyncAt: null,
      }),
    ).toEqual({
      tone: 'synced',
      text: 'Sincronizado',
    });
  });

  it('shows sync error labels instead of Offline when state is error', () => {
    const singlePendingErr = formatSyncStatusLabel({
      state: 'error',
      pendingCount: 1,
      openConflictCount: 0,
      lastSyncAt: null,
    });
    expect(singlePendingErr).toEqual({
      tone: 'pending',
      text: '1 registro pendente · Erro ao sincronizar',
      actionLabel: 'Tentar',
    });
    expect(singlePendingErr.text).not.toContain('Offline');

    const multiPendingErr = formatSyncStatusLabel({
      state: 'error',
      pendingCount: 4,
      openConflictCount: 0,
      lastSyncAt: null,
    });
    expect(multiPendingErr).toEqual({
      tone: 'pending',
      text: '4 registros pendentes · Erro ao sincronizar',
      actionLabel: 'Tentar',
    });
    expect(multiPendingErr.text).not.toContain('Offline');

    const zeroPendingErr = formatSyncStatusLabel({
      state: 'error',
      pendingCount: 0,
      openConflictCount: 0,
      lastSyncAt: null,
    });
    expect(zeroPendingErr).toEqual({
      tone: 'error',
      text: 'Erro ao sincronizar · Salvo neste celular',
      actionLabel: 'Tentar',
    });
    expect(zeroPendingErr.text).not.toContain('Offline');
    expect(zeroPendingErr.text).not.toContain('Sem internet');
  });

  it('describes bottle, diaper, remote deletion, conflict reasons, and broken JSON safely without throwing', () => {
    const caregivers = {
      'cg-ana': 'Ana',
      'cg-bruno': 'Bruno',
    };
    const tz = 'America/Sao_Paulo';

    expect(formatConflictReasonLabel('revision_conflict')).toBe(
      'Editado nos dois celulares ao mesmo tempo',
    );
    expect(formatConflictReasonLabel('competing_active_timer')).toBe(
      'Cronômetro iniciado nos dois celulares',
    );

    const bottleJson = JSON.stringify({
      event: {
        id: 'ev-bottle-1',
        child_id: 'child-helena',
        caregiver_id: 'cg-ana',
        activity_code: 'bottle',
        start_at: '2026-12-21T05:15:00.000Z',
        end_at: null,
        status: 'completed',
        note: 'Mamou tranquila',
      },
      segments: [],
      volume: {
        event_id: 'ev-bottle-1',
        amount_ml: toCanonicalMl(120, 'ml'),
        entered_amount: 120,
        entered_unit: 'ml',
      },
      diaper: null,
    });

    expect(extractConflictChildId(bottleJson)).toBe('child-helena');
    const bottleDesc = describeConflictPayload(bottleJson, tz, 'ml', caregivers);
    expect(bottleDesc).toEqual({
      title: 'Mamadeira',
      timeLabel: '21/12/2026 às 02:15',
      detail: '120 mL',
      caregiverLabel: 'Ana',
      note: 'Mamou tranquila',
      isDeleted: false,
    });

    const diaperJson = JSON.stringify({
      event: {
        id: 'ev-diaper-1',
        child_id: 'child-helena',
        caregiver_id: 'cg-bruno',
        activity_code: 'diaper',
        start_at: '2026-12-21T07:00:00.000Z',
        end_at: null,
        status: 'completed',
        note: null,
      },
      segments: [],
      volume: null,
      diaper: {
        event_id: 'ev-diaper-1',
        is_wet: 1,
        is_dirty: 1,
      },
    });

    const diaperDesc = describeConflictPayload(diaperJson, tz, 'ml', caregivers);
    expect(diaperDesc).toEqual({
      title: 'Fralda',
      timeLabel: '21/12/2026 às 04:00',
      detail: 'Xixi e cocô',
      caregiverLabel: 'Bruno',
      note: null,
      isDeleted: false,
    });

    const deletedRemoteJson = JSON.stringify({
      event: {
        id: 'ev-bottle-1',
        child_id: 'child-helena',
        caregiver_id: 'cg-bruno',
        activity_code: 'bottle',
        start_at: '2026-12-21T05:15:00.000Z',
        end_at: null,
        status: 'completed',
        note: null,
      },
      deletedAt: '2026-12-21T05:30:00.000Z',
    });

    const deletedDesc = describeConflictPayload(deletedRemoteJson, tz, 'ml', caregivers);
    expect(deletedDesc.isDeleted).toBe(true);
    expect(deletedDesc.title).toBe('Mamadeira');
    expect(deletedDesc.detail).toBe('Registro excluído');

    // Corrupt / malformed JSON never throws
    const invalidDesc = describeConflictPayload('{broken-json', tz, 'ml', caregivers);
    expect(invalidDesc.isDeleted).toBe(false);
    expect(invalidDesc.title).toBe('Registro indisponível');
    expect(extractConflictChildId('{broken-json')).toBeNull();
  });
});
