/**
 * @jest-environment node
 *
 * Tests for the moneytor_transactions → budget_transactions promotion step
 * inside syncMoneytorForHousehold. The Moneytor API fetch + the
 * importTransactions helper are mocked; we only assert the mapping shape and
 * the dedup-by-moneytorId behaviour the sync code is responsible for.
 */

jest.mock('@/lib/db', () => ({
  prisma: {
    moneytorTransaction: {
      findFirst: jest.fn(),
      upsert: jest.fn(),
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    moneytorStockHolding: {
      deleteMany: jest.fn(),
      upsert: jest.fn(),
    },
    moneytorStockSnapshot: {
      upsert: jest.fn(),
    },
    moneytorAccount: {
      upsert: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
    },
    moneytorAccountSnapshot: {
      upsert: jest.fn(),
    },
    moneytorPensionFund: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
      upsert: jest.fn(),
    },
    moneytorPensionSnapshot: {
      upsert: jest.fn(),
    },
    moneytorRealEstate: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
      upsert: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    moneytorRealEstateSnapshot: {
      upsert: jest.fn(),
    },
    moneytorInsurancePolicy: {
      deleteMany: jest.fn(),
      createMany: jest.fn(),
      aggregate: jest.fn().mockResolvedValue({ _max: { sourceUpdatedAt: null } }),
    },
    budgetTransaction: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      update: jest.fn(),
    },
    budgetTransactionTag: {
      create: jest.fn(),
    },
    $transaction: jest.fn((calls) => Promise.all(calls)),
  },
}));

jest.mock('@/lib/api/moneytor', () => ({
  fetchMoneytorTransactions: jest.fn(),
  fetchMoneytorAssets: jest.fn(),
  fetchMoneytorInsurance: jest
    .fn()
    .mockResolvedValue({ policies: [], complete: true, lastUpdated: null }),
  MoneytorApiError: class extends Error {},
}));

jest.mock('@/lib/utils/import-transactions', () => ({
  importTransactions: jest.fn(),
}));

import {
  syncMoneytorForHousehold,
  forceResyncMoneytorTransactionsForHousehold,
  ForceResyncRangeError,
} from '../moneytor-sync';
import { prisma } from '@/lib/db';
import {
  fetchMoneytorTransactions,
  fetchMoneytorAssets,
  fetchMoneytorInsurance,
} from '../moneytor';
import { importTransactions } from '@/lib/utils/import-transactions';

const mockPrisma = prisma as jest.Mocked<typeof prisma>;
const mockFetchTransactions = fetchMoneytorTransactions as jest.MockedFunction<
  typeof fetchMoneytorTransactions
>;
const mockFetchAssets = fetchMoneytorAssets as jest.MockedFunction<typeof fetchMoneytorAssets>;
const mockImportTransactions = importTransactions as jest.MockedFunction<typeof importTransactions>;
const mockFetchInsurance = fetchMoneytorInsurance as jest.MockedFunction<
  typeof fetchMoneytorInsurance
>;

describe('syncMoneytorForHousehold → budget_transactions promotion', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Sync of the moneytor_transactions table itself succeeds with no rows
    // (we don't care about the first two phases in these tests).
    (mockPrisma.moneytorTransaction.findFirst as jest.Mock).mockResolvedValue(null);
    mockFetchTransactions.mockResolvedValue([]);
    mockFetchAssets.mockResolvedValue([]);
  });

  it('promotes a moneytor row into budget_transactions via importTransactions', async () => {
    (mockPrisma.moneytorTransaction.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'mt-1',
        transactionDate: new Date('2026-05-15T00:00:00Z'),
        amount: -150,
        currency: 'ILS',
        description: 'STARBUCKS TLV',
        category: 'COFFEE_&_SNACKS',
        accountId: 'AAA_LONG_ACCOUNT_ID_SUFFIX',
        type: 'CARD',
      },
    ]);
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValue([]);
    mockImportTransactions.mockResolvedValue({
      created: 1,
      duplicatesSkipped: 0,
      payeesCreated: ['STARBUCKS TLV'],
    });

    const summary = await syncMoneytorForHousehold('household-1');

    expect(summary.budgetCreated).toBe(1);
    expect(summary.budgetSkipped).toBe(0);
    expect(mockImportTransactions).toHaveBeenCalledTimes(1);
    const [householdId, inputs] = mockImportTransactions.mock.calls[0];
    expect(householdId).toBe('household-1');
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      type: 'expense', // negative amount → expense
      transactionDate: '2026-05-15',
      amountIls: 150, // abs
      amountOriginal: 150,
      currency: 'ILS',
      payeeName: 'STARBUCKS TLV',
      paymentMethod: 'credit_card', // CARD → credit_card
      paymentIdentifier: 'CCOUNT_ID_SUFFIX'.slice(-12), // last 12 chars of accountId
      source: 'moneytor_sync',
      moneytorId: 'mt-1',
    });
  });

  it('skips moneytor rows already promoted (idempotent)', async () => {
    (mockPrisma.moneytorTransaction.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'mt-already',
        transactionDate: new Date('2026-05-15T00:00:00Z'),
        amount: -50,
        currency: 'ILS',
        description: 'X',
        category: 'OTHER',
        accountId: 'AAA',
        type: 'CARD',
      },
    ]);
    // Already in budget_transactions:
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValue([
      { moneytorId: 'mt-already' },
    ]);

    const summary = await syncMoneytorForHousehold('household-1');

    expect(summary.budgetCreated).toBe(0);
    expect(summary.budgetSkipped).toBe(0);
    // importTransactions should not be called because the input list is empty
    expect(mockImportTransactions).not.toHaveBeenCalled();
  });

  it('derives income from positive amounts and maps CHECKING to bank_transfer', async () => {
    (mockPrisma.moneytorTransaction.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'mt-salary',
        transactionDate: new Date('2026-05-01T00:00:00Z'),
        amount: 10000,
        currency: 'ILS',
        description: 'EMPLOYER LTD',
        category: 'INCOME',
        accountId: 'CHK_ACCOUNT',
        type: 'CHECKING',
      },
    ]);
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValue([]);
    mockImportTransactions.mockResolvedValue({
      created: 1,
      duplicatesSkipped: 0,
      payeesCreated: [],
    });

    await syncMoneytorForHousehold('household-1');

    const inputs = mockImportTransactions.mock.calls[0][1];
    expect(inputs[0]).toMatchObject({
      type: 'income',
      amountIls: 10000,
      paymentMethod: 'bank_transfer',
    });
  });

  it('returns duplicatesSkipped from importTransactions as budgetSkipped', async () => {
    (mockPrisma.moneytorTransaction.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'mt-conflict',
        transactionDate: new Date('2026-05-15T00:00:00Z'),
        amount: -100,
        currency: 'ILS',
        description: 'CONFLICT VENDOR',
        category: 'GROCERIES',
        accountId: 'AAAA',
        type: 'CARD',
      },
    ]);
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValue([]);
    // Pre-existing CSV row at same date/payee/amount: importTransactions reports the skip
    mockImportTransactions.mockResolvedValue({
      created: 0,
      duplicatesSkipped: 1,
      payeesCreated: [],
    });

    const summary = await syncMoneytorForHousehold('household-1');

    expect(summary.budgetCreated).toBe(0);
    expect(summary.budgetSkipped).toBe(1);
  });
});

describe('syncMoneytorForHousehold → fetch date window', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchTransactions.mockResolvedValue([]);
    mockFetchAssets.mockResolvedValue([]);
    (mockPrisma.moneytorTransaction.findMany as jest.Mock).mockResolvedValue([]);
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValue([]);
  });

  it('on first sync (no stored rows) fetches only from May 2026 onward', async () => {
    (mockPrisma.moneytorTransaction.findFirst as jest.Mock).mockResolvedValue(null);

    await syncMoneytorForHousehold('household-1');

    expect(mockFetchTransactions).toHaveBeenCalledWith({ from: '2026-05-01' });
  });

  it('on subsequent syncs fetches from latest transaction date minus 7-day safety window', async () => {
    (mockPrisma.moneytorTransaction.findFirst as jest.Mock).mockResolvedValue({
      transactionDate: new Date('2026-06-10T00:00:00Z'),
    });

    await syncMoneytorForHousehold('household-1');

    expect(mockFetchTransactions).toHaveBeenCalledWith({ from: '2026-06-03' });
  });
});

describe('forceResyncMoneytorTransactionsForHousehold', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchTransactions.mockResolvedValue([]);
    (mockPrisma.moneytorTransaction.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
    (mockPrisma.moneytorTransaction.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.budgetTransaction.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
    (mockPrisma.budgetTransaction.update as jest.Mock).mockResolvedValue({});
    (mockPrisma.budgetTransactionTag.create as jest.Mock).mockResolvedValue({});
    // Default so extra reads (drop-log lookup, adoption candidates) fall back to
    // empty; each test overrides the specific reads it cares about via *Once.
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValue([]);
  });

  it('rejects pre-cutoff ranges', async () => {
    await expect(
      forceResyncMoneytorTransactionsForHousehold('household-1', {
        from: '2026-04-01',
        to: '2026-04-30',
      })
    ).rejects.toBeInstanceOf(ForceResyncRangeError);
  });

  it('rejects from > to', async () => {
    await expect(
      forceResyncMoneytorTransactionsForHousehold('household-1', {
        from: '2026-06-10',
        to: '2026-06-01',
      })
    ).rejects.toBeInstanceOf(ForceResyncRangeError);
  });

  it('fuzzy-matches a fresh row to an existing one and re-points the linked budget_transaction', async () => {
    // existingMoneytor read (step 1)
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-old',
          description: 'COFFEE SHOP',
          transactionDate: new Date('2026-06-05T00:00:00Z'),
          amount: -42.5,
          accountId: 'CHK-001',
        },
      ])
      // freshMoneytorRows read after upsert (step 7 first call)
      .mockResolvedValueOnce([
        {
          id: 'mt-new',
          transactionDate: new Date('2026-06-05T00:00:00Z'),
          amount: -42.5,
          currency: 'ILS',
          description: 'COFFEE SHOP',
          category: 'COFFEE',
          accountId: 'CHK-001',
          type: 'CARD',
        },
      ]);

    // linkedBudget read for re-link (step 5)
    (mockPrisma.budgetTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: 'bt-1', moneytorId: 'mt-old' }])
      // alreadyLinked read in promote step (step 7) — after re-link, bt-1 already points at mt-new
      .mockResolvedValueOnce([{ moneytorId: 'mt-new' }]);

    (mockPrisma.moneytorTransaction.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

    mockFetchTransactions.mockResolvedValue([
      {
        id: 'mt-new', // Moneytor reassigned the id
        date: '2026-06-05',
        amount: -42.5,
        currency: 'ILS',
        description: 'COFFEE SHOP',
        category: 'COFFEE',
        accountId: 'CHK-001',
        type: 'CARD',
      },
    ]);

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    expect(summary.fetched).toBe(1);
    expect(summary.editsPreserved).toBe(1);
    expect(summary.budgetCreated).toBe(0); // nothing new to promote
    expect(summary.deletedBudget).toBe(0); // re-linked, not deleted

    // The old budget row's moneytorId was re-pointed to the fresh id.
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-1' },
      data: { moneytorId: 'mt-new' },
    });

    // The upsert call stamped replacesMoneytorId so we have an audit trail.
    const upsertCall = (mockPrisma.moneytorTransaction.upsert as jest.Mock).mock.calls[0][0];
    expect(upsertCall.create.replacesMoneytorId).toBe('mt-old');
    expect(upsertCall.update.replacesMoneytorId).toBe('mt-old');

    // Old moneytor row was deleted (id not in the fresh id set).
    expect(mockPrisma.moneytorTransaction.deleteMany).toHaveBeenCalledWith({
      where: { householdId: 'household-1', id: { in: ['mt-old'] } },
    });
  });

  it('excludes soft-deleted rows from the linked-budget lookup so a merged twin cannot be repointed or freed', async () => {
    // A rule-2 twin (dedupe-moneytor-twins.ts) is soft-deleted but keeps its
    // own real moneytorId on purpose, as the marker that stops it being
    // re-promoted. The rolling resync's linkedBudget read (step 5) must
    // exclude isDeleted rows — otherwise it could repoint a dead twin's id
    // to a fresh row (the genuinely new transaction that id belongs to can
    // then never be promoted) or hard-delete it and free the id for
    // re-promotion, resurrecting the exact duplicate the merge removed.
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-old',
          description: 'COFFEE SHOP',
          transactionDate: new Date('2026-06-05T00:00:00Z'),
          amount: -42.5,
          accountId: 'CHK-001',
        },
      ])
      .mockResolvedValueOnce([]);

    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValueOnce([]);
    mockFetchTransactions.mockResolvedValue([]);

    await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    const linkedBudgetCall = (mockPrisma.budgetTransaction.findMany as jest.Mock).mock.calls[0][0];
    expect(linkedBudgetCall.where.isDeleted).toBe(false);
  });

  it('deletes orphaned budget_transactions when their moneytor row has no fresh match', async () => {
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-orphan',
          description: 'DUPLICATE',
          transactionDate: new Date('2026-06-05T00:00:00Z'),
          amount: -10,
          accountId: 'CHK-001',
        },
      ])
      .mockResolvedValueOnce([]); // no fresh rows post-resync

    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'bt-orphan', moneytorId: 'mt-orphan', categoryId: null, _count: { tags: 0 } },
    ]);

    (mockPrisma.budgetTransaction.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
    (mockPrisma.moneytorTransaction.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

    // Moneytor returns nothing in the range (data corrected away)
    mockFetchTransactions.mockResolvedValue([]);

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    expect(summary.fetched).toBe(0);
    expect(summary.deletedBudget).toBe(1);
    expect(summary.editsPreserved).toBe(0);

    expect(mockPrisma.budgetTransaction.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['bt-orphan'] } },
    });
  });

  it('promotes a brand new fresh row that has no existing match', async () => {
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([]) // no existing rows in range
      .mockResolvedValueOnce([
        {
          id: 'mt-new-only',
          transactionDate: new Date('2026-06-05T00:00:00Z'),
          amount: -25,
          currency: 'ILS',
          description: 'NEW STORE',
          category: 'GROCERIES',
          accountId: 'CHK-001',
          type: 'CARD',
        },
      ]);

    // Only ONE budgetTransaction.findMany runs here: step 5 (linked rows) is
    // skipped because there are no existing moneytor rows in range, so only
    // step 7's "already linked" read fires. Queuing a second once-value would
    // leak into the next test (clearAllMocks doesn't drain the once-queue).
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValueOnce([]); // not yet promoted

    mockFetchTransactions.mockResolvedValue([
      {
        id: 'mt-new-only',
        date: '2026-06-05',
        amount: -25,
        currency: 'ILS',
        description: 'NEW STORE',
        category: 'GROCERIES',
        accountId: 'CHK-001',
        type: 'CARD',
      },
    ]);

    mockImportTransactions.mockResolvedValue({
      created: 1,
      duplicatesSkipped: 0,
      payeesCreated: [],
    });

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    expect(summary.budgetCreated).toBe(1);
    expect(summary.editsPreserved).toBe(0);
    expect(summary.deletedBudget).toBe(0);
  });

  it('preserves a categorized budget row when Moneytor keeps the id but corrects the fields', async () => {
    // A pending card charge settles: same Moneytor id, but the date/amount/
    // description all drift. The old snapshot (step 1) has the pending values;
    // the fresh fetch has the settled ones. The budget row (with the user's
    // category) must survive untouched — not be deleted + recreated uncategorized.
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-x',
          description: 'PENDING AUTH',
          transactionDate: new Date('2026-06-05T00:00:00Z'),
          amount: -100,
          accountId: 'CHK-001',
        },
      ])
      // freshMoneytorRows read (step 7) — same id, corrected fields
      .mockResolvedValueOnce([
        {
          id: 'mt-x',
          transactionDate: new Date('2026-06-06T00:00:00Z'),
          amount: -105,
          currency: 'ILS',
          description: 'MERCHANT XYZ',
          category: 'DINING',
          accountId: 'CHK-001',
          type: 'CARD',
        },
      ]);

    (mockPrisma.budgetTransaction.findMany as jest.Mock)
      // linkedBudget (step 5) — the categorized row still points at mt-x
      .mockResolvedValueOnce([{ id: 'bt-x', moneytorId: 'mt-x' }])
      // alreadyLinked (step 7) — still linked because we preserved it
      .mockResolvedValueOnce([{ moneytorId: 'mt-x' }]);

    mockFetchTransactions.mockResolvedValue([
      {
        id: 'mt-x', // same id, drifted fields
        date: '2026-06-06',
        amount: -105,
        currency: 'ILS',
        description: 'MERCHANT XYZ',
        category: 'DINING',
        accountId: 'CHK-001',
        type: 'CARD',
      },
    ]);

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    // The budget row is neither deleted nor recreated — the category survives.
    expect(summary.deletedBudget).toBe(0);
    expect(summary.budgetCreated).toBe(0);
    expect(summary.editsPreserved).toBe(1);
    expect(mockPrisma.budgetTransaction.deleteMany).not.toHaveBeenCalled();
    expect(mockImportTransactions).not.toHaveBeenCalled();
    // The stale Moneytor id is NOT deleted — it's still live.
    expect(mockPrisma.moneytorTransaction.deleteMany).not.toHaveBeenCalled();
    // But its denormalized financial fields ARE refreshed to Moneytor's
    // corrected values (amount -100 → -105, date 06-05 → 06-06), while the
    // moneytorId (and thus the category) is left intact.
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-x' },
      data: {
        type: 'expense',
        amountIls: 105,
        amountOriginal: 105,
        currency: 'ILS',
        transactionDate: new Date('2026-06-06T00:00:00Z'),
      },
    });
  });

  it('unlinks (keeps) an edited row when its Moneytor source vanishes with no successor', async () => {
    // Moneytor stops returning a transaction the user had categorized. Rather
    // than delete it (losing the category), the row is unlinked and survives as
    // a manual transaction.
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-gone',
          description: 'OLD CHARGE',
          transactionDate: new Date('2026-06-05T00:00:00Z'),
          amount: -50,
          accountId: 'CHK-001',
        },
      ])
      .mockResolvedValueOnce([]); // nothing fresh in range

    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'bt-cat', moneytorId: 'mt-gone', categoryId: 'cat-1', _count: { tags: 0 } },
    ]);

    mockFetchTransactions.mockResolvedValue([]);

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    expect(summary.deletedBudget).toBe(0);
    expect(summary.budgetCreated).toBe(0);
    expect(summary.editsPreserved).toBe(1);
    expect(mockPrisma.budgetTransaction.deleteMany).not.toHaveBeenCalled();
    expect(mockImportTransactions).not.toHaveBeenCalled();
    // The row was unlinked (moneytorId cleared), not deleted.
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-cat' },
      data: { moneytorId: null },
    });
  });

  it("takes over a merged twin's live id instead of dropping an uncategorized survivor", async () => {
    // Pending row (mt-pending) was merged with its settled copy (mt-settled,
    // now on a soft-deleted twin). Moneytor then drops mt-pending. The survivor
    // must switch to mt-settled, not be deleted — else the charge is lost.
    const settled = {
      id: 'mt-settled',
      date: '2026-12-03',
      amount: -324.16,
      currency: 'ILS',
      description: 'סונול',
      category: 'CAR',
      accountId: 'CARD-001',
      type: 'CARD',
    };
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-pending',
          description: 'סונול',
          transactionDate: new Date('2026-12-01T00:00:00Z'),
          amount: -324.16,
          accountId: 'CARD-001',
        },
        {
          id: 'mt-settled',
          description: 'סונול',
          transactionDate: new Date('2026-12-03T00:00:00Z'),
          amount: -324.16,
          accountId: 'CARD-001',
        },
      ])
      .mockResolvedValueOnce([
        { ...settled, transactionDate: new Date('2026-12-03T00:00:00Z'), extraInfo: null },
      ]);
    mockFetchTransactions.mockResolvedValue([settled]);

    (mockPrisma.budgetTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'bt-survivor',
          moneytorId: 'mt-pending',
          categoryId: null,
          mergedFrom: { id: 'bt-twin', moneytorId: 'mt-settled', isDeleted: true },
          _count: { tags: 0 },
        },
      ])
      // step 7 alreadyLinked: survivor now holds mt-settled
      .mockResolvedValueOnce([{ moneytorId: 'mt-settled' }]);

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-11-25',
      to: '2026-12-05',
    });

    expect(summary.deletedBudget).toBe(0);
    expect(mockPrisma.budgetTransaction.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-twin' },
      data: { moneytorId: null },
    });
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-survivor' },
      data: { moneytorId: 'mt-settled' },
    });
    // moneytor_id is UNIQUE: the twin must be cleared before the survivor claims it.
    const calls = (mockPrisma.budgetTransaction.update as jest.Mock).mock.calls.map(
      (c) => c[0].where.id
    );
    expect(calls.indexOf('bt-twin')).toBeLessThan(calls.indexOf('bt-survivor'));
    expect(mockImportTransactions).not.toHaveBeenCalled();
  });

  it("takes over a merged twin's live id for a CATEGORIZED survivor instead of unlinking it", async () => {
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-pending',
          description: 'SONOL',
          transactionDate: new Date('2026-12-01T00:00:00Z'),
          amount: -324.16,
          accountId: 'CARD-001',
        },
        {
          id: 'mt-settled',
          description: 'SONOL',
          transactionDate: new Date('2026-12-03T00:00:00Z'),
          amount: -324.16,
          accountId: 'CARD-001',
        },
      ])
      .mockResolvedValueOnce([]);
    mockFetchTransactions.mockResolvedValue([
      {
        id: 'mt-settled',
        date: '2026-12-03',
        amount: -324.16,
        currency: 'ILS',
        description: 'SONOL',
        category: 'CAR',
        accountId: 'CARD-001',
        type: 'CARD',
      },
    ]);
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: 'bt-survivor',
        moneytorId: 'mt-pending',
        categoryId: 'cat-car',
        mergedFrom: { id: 'bt-twin', moneytorId: 'mt-settled', isDeleted: true },
        _count: { tags: 0 },
      },
    ]);

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-11-25',
      to: '2026-12-05',
    });

    expect(summary.deletedBudget).toBe(0);
    expect(summary.editsPreserved).toBe(1);
    expect(mockPrisma.budgetTransaction.deleteMany).not.toHaveBeenCalled();
    // Survivor keeps a live link (not unlinked to a manual row).
    expect(mockPrisma.budgetTransaction.update).not.toHaveBeenCalledWith({
      where: { id: 'bt-survivor' },
      data: { moneytorId: null },
    });
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-survivor' },
      data: { moneytorId: 'mt-settled' },
    });
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-twin' },
      data: { moneytorId: null },
    });
  });

  it("still drops an uncategorized survivor when its merged twin's id is NOT live", async () => {
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-pending',
          description: 'SONOL',
          transactionDate: new Date('2026-12-01T00:00:00Z'),
          amount: -324.16,
          accountId: 'CARD-001',
        },
      ])
      .mockResolvedValueOnce([]);
    mockFetchTransactions.mockResolvedValue([]);
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: 'bt-survivor',
        moneytorId: 'mt-pending',
        categoryId: null,
        mergedFrom: { id: 'bt-twin', moneytorId: 'mt-settled-gone', isDeleted: true },
        _count: { tags: 0 },
      },
    ]);
    (mockPrisma.budgetTransaction.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-11-25',
      to: '2026-12-05',
    });

    expect(summary.deletedBudget).toBe(1);
    expect(mockPrisma.budgetTransaction.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['bt-survivor'] } },
    });
    // The twin's parked id is left alone.
    expect(mockPrisma.budgetTransaction.update).not.toHaveBeenCalledWith({
      where: { id: 'bt-twin' },
      data: { moneytorId: null },
    });
  });

  it('adopts an edited unlinked row by content instead of creating a duplicate', async () => {
    // A previously-unlinked, categorized row is re-attached to a fresh Moneytor
    // row (new id) matched by account + amount + near date — no new row, no lost
    // category, and NOT relying on the Moneytor id.
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([]) // no existing moneytor rows in range → step 5 skipped
      .mockResolvedValueOnce([
        {
          id: 'mt-fresh',
          transactionDate: new Date('2026-06-06T00:00:00Z'),
          amount: -70,
          currency: 'ILS',
          description: 'MERCHANT',
          category: 'DINING',
          accountId: 'CHK-999',
          type: 'CARD',
        },
      ]);

    (mockPrisma.budgetTransaction.findMany as jest.Mock)
      // alreadyLinked (step 7) — none linked to mt-fresh yet
      .mockResolvedValueOnce([])
      // adoption candidates — the edited, unlinked row
      .mockResolvedValueOnce([
        {
          id: 'bt-adopt',
          type: 'expense',
          paymentIdentifier: 'CHK-999',
          amountIls: 70,
          transactionDate: new Date('2026-06-05T00:00:00Z'),
        },
      ]);

    mockFetchTransactions.mockResolvedValue([
      {
        id: 'mt-fresh',
        date: '2026-06-06',
        amount: -70,
        currency: 'ILS',
        description: 'MERCHANT',
        category: 'DINING',
        accountId: 'CHK-999',
        type: 'CARD',
      },
    ]);

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    expect(summary.budgetCreated).toBe(0);
    expect(summary.editsPreserved).toBe(1);
    expect(mockImportTransactions).not.toHaveBeenCalled();
    // The existing edited row adopts the fresh id + corrected fields.
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-adopt' },
      data: {
        moneytorId: 'mt-fresh',
        type: 'expense',
        amountIls: 70,
        amountOriginal: 70,
        currency: 'ILS',
        transactionDate: new Date('2026-06-06T00:00:00Z'),
      },
    });
  });

  it('does NOT adopt across type — a fresh expense cannot take over an income row', async () => {
    // A categorized INCOME row (+70) and a fresh EXPENSE (-70) share the account
    // and magnitude within the window (a refund/charge pair). Adoption must not
    // flip the income into an expense; the fresh expense is created fresh.
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([]) // step 5 skipped
      .mockResolvedValueOnce([
        {
          id: 'mt-exp',
          transactionDate: new Date('2026-06-06T00:00:00Z'),
          amount: -70,
          currency: 'ILS',
          description: 'MERCHANT',
          category: 'DINING',
          accountId: 'CHK-999',
          type: 'CARD',
        },
      ]);

    (mockPrisma.budgetTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([]) // alreadyLinked
      // candidate is an INCOME row (wrong sign) — must be ignored
      .mockResolvedValueOnce([
        {
          id: 'bt-income',
          type: 'income',
          paymentIdentifier: 'CHK-999',
          amountIls: 70,
          transactionDate: new Date('2026-06-05T00:00:00Z'),
        },
      ]);

    mockFetchTransactions.mockResolvedValue([
      {
        id: 'mt-exp',
        date: '2026-06-06',
        amount: -70,
        currency: 'ILS',
        description: 'MERCHANT',
        category: 'DINING',
        accountId: 'CHK-999',
        type: 'CARD',
      },
    ]);
    mockImportTransactions.mockResolvedValue({
      created: 1,
      duplicatesSkipped: 0,
      payeesCreated: [],
    });

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    // No adoption: the income row is untouched, the expense is promoted fresh.
    expect(mockPrisma.budgetTransaction.update).not.toHaveBeenCalled();
    expect(mockImportTransactions).toHaveBeenCalled();
    expect(summary.budgetCreated).toBe(1);
    expect(summary.editsPreserved).toBe(0);
  });

  it('counts an unlink-then-adopt in the same run only once', async () => {
    // Same run: Moneytor drops mt-old (id changes) → the categorized row is
    // unlinked in step 5, then re-adopted by content in step 7. editsPreserved
    // must be 1, not 2.
    (mockPrisma.moneytorTransaction.findMany as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'mt-old',
          description: 'PENDING',
          transactionDate: new Date('2026-06-05T00:00:00Z'),
          amount: -70,
          accountId: 'CHK-999',
        },
      ])
      // freshMoneytorRows (step 7): the new id
      .mockResolvedValueOnce([
        {
          id: 'mt-new',
          transactionDate: new Date('2026-06-06T00:00:00Z'),
          amount: -70,
          currency: 'ILS',
          description: 'MERCHANT XYZ',
          category: 'DINING',
          accountId: 'CHK-999',
          type: 'CARD',
        },
      ]);

    (mockPrisma.budgetTransaction.findMany as jest.Mock)
      // linkedBudget (step 5): edited row on the old id (no fuzzy successor since
      // description differs) → gets unlinked
      .mockResolvedValueOnce([
        { id: 'bt-1', moneytorId: 'mt-old', categoryId: 'cat-1', _count: { tags: 0 } },
      ])
      // alreadyLinked (step 7): mt-new not yet linked
      .mockResolvedValueOnce([])
      // adoption candidates: the just-unlinked row
      .mockResolvedValueOnce([
        {
          id: 'bt-1',
          type: 'expense',
          paymentIdentifier: 'CHK-999',
          amountIls: 70,
          transactionDate: new Date('2026-06-05T00:00:00Z'),
        },
      ]);

    mockFetchTransactions.mockResolvedValue([
      {
        id: 'mt-new',
        date: '2026-06-06',
        amount: -70,
        currency: 'ILS',
        description: 'MERCHANT XYZ',
        category: 'DINING',
        accountId: 'CHK-999',
        type: 'CARD',
      },
    ]);

    const summary = await forceResyncMoneytorTransactionsForHousehold('household-1', {
      from: '2026-06-01',
      to: '2026-06-10',
    });

    expect(summary.budgetCreated).toBe(0);
    expect(mockImportTransactions).not.toHaveBeenCalled();
    // Unlinked (1) then adopted (1) — but it's one row, so editsPreserved is 1.
    expect(summary.editsPreserved).toBe(1);
    // bt-1 was unlinked then re-adopted onto the fresh id.
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-1' },
      data: { moneytorId: null },
    });
    expect(mockPrisma.budgetTransaction.update).toHaveBeenCalledWith({
      where: { id: 'bt-1' },
      data: {
        moneytorId: 'mt-new',
        type: 'expense',
        amountIls: 70,
        amountOriginal: 70,
        currency: 'ILS',
        transactionDate: new Date('2026-06-06T00:00:00Z'),
      },
    });
  });
});

describe('syncMoneytorForHousehold → insurance policies', () => {
  const policy = {
    id: 'pol-1',
    policyNumber: 12345,
    title: 'Health',
    company: 'Harel',
    monthlyPremium: 120.5,
    annualPremium: 1446,
    insuredName: 'Alice',
    coverages: [{ displayLabel: 'Surgery', monthlyPremium: 120.5 }],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (mockPrisma.moneytorTransaction.findFirst as jest.Mock).mockResolvedValue(null);
    (mockPrisma.moneytorTransaction.findMany as jest.Mock).mockResolvedValue([]);
    (mockPrisma.budgetTransaction.findMany as jest.Mock).mockResolvedValue([]);
    mockFetchTransactions.mockResolvedValue([]);
    mockFetchAssets.mockResolvedValue([]);
  });

  afterEach(() => {
    // Restore the module-level default so other describes see an empty, complete response.
    mockFetchInsurance.mockResolvedValue({ policies: [], complete: true, lastUpdated: null });
  });

  it('replaces the household rows with the fetched policies', async () => {
    mockFetchInsurance.mockResolvedValue({ policies: [policy], complete: true, lastUpdated: null });

    const summary = await syncMoneytorForHousehold('household-1');

    expect(summary.insurancePoliciesUpserted).toBe(1);
    expect(mockPrisma.moneytorInsurancePolicy.deleteMany).toHaveBeenCalledWith({
      where: { householdId: 'household-1' },
    });
    const { data } = (mockPrisma.moneytorInsurancePolicy.createMany as jest.Mock).mock.calls[0][0];
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      policyKey: 'pol-1',
      policyNumber: '12345', // stringified
      title: 'Health',
      company: 'Harel',
      companyShort: null,
      monthlyPremium: 120.5,
      annualPremium: 1446,
      insuredName: 'Alice',
      householdId: 'household-1',
    });
  });

  it.each([
    ['incomplete', { policies: [policy], complete: false, lastUpdated: null }],
    ['empty', { policies: [], complete: true, lastUpdated: null }],
  ])('skips the refresh when the response is %s', async (_label, response) => {
    mockFetchInsurance.mockResolvedValue(response);

    const summary = await syncMoneytorForHousehold('household-1');

    expect(summary.insurancePoliciesUpserted).toBe(0);
    expect(mockPrisma.moneytorInsurancePolicy.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.moneytorInsurancePolicy.createMany).not.toHaveBeenCalled();
  });

  it('skips the refresh when Moneytor has nothing newer than what is stored', async () => {
    (mockPrisma.moneytorInsurancePolicy.aggregate as jest.Mock).mockResolvedValueOnce({
      _max: { sourceUpdatedAt: new Date('2026-08-19T15:59:00Z') },
    });
    mockFetchInsurance.mockResolvedValue({
      policies: [policy],
      complete: true,
      lastUpdated: new Date('2026-08-19T15:59:00Z'),
    });

    const summary = await syncMoneytorForHousehold('household-1');

    expect(summary.insurancePoliciesUpserted).toBe(0);
    expect(mockPrisma.moneytorInsurancePolicy.createMany).not.toHaveBeenCalled();
  });

  it('refreshes and stamps rows when Moneytor is newer', async () => {
    (mockPrisma.moneytorInsurancePolicy.aggregate as jest.Mock).mockResolvedValueOnce({
      _max: { sourceUpdatedAt: new Date('2026-08-19T15:59:00Z') },
    });
    const newer = new Date('2026-10-01T09:00:00Z');
    mockFetchInsurance.mockResolvedValue({
      policies: [policy],
      complete: true,
      lastUpdated: newer,
    });

    const summary = await syncMoneytorForHousehold('household-1');

    expect(summary.insurancePoliciesUpserted).toBe(1);
    const { data } = (mockPrisma.moneytorInsurancePolicy.createMany as jest.Mock).mock.calls[0][0];
    expect(data[0].sourceUpdatedAt).toEqual(newer);
  });

  it('does not fail the whole sync when the insurance fetch throws', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockFetchInsurance.mockRejectedValue(new Error('moneytor down'));

    const summary = await syncMoneytorForHousehold('household-1');

    expect(summary.householdId).toBe('household-1');
    expect(summary.insurancePoliciesUpserted).toBe(0);
    expect(errSpy).toHaveBeenCalledWith('Insurance sync failed (continuing):', expect.any(Error));
    errSpy.mockRestore();
  });
});
