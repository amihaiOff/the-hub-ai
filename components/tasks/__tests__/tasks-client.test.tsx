/**
 * Unit tests for the "This week" filter toggle in TasksClient. The views and
 * dialogs are stubbed: these tests only cover which tasks reach the active view
 * and what a quick-add creates.
 */

import { render, screen, fireEvent } from '@testing-library/react';
import type { TaskRow } from '@/lib/hooks/use-tasks';

const createMutate = jest.fn();
const loaded: { tasks: TaskRow[] } = { tasks: [] };

jest.mock('@/lib/hooks/use-tasks', () => ({
  useTasks: jest.fn(() => ({ data: loaded.tasks, isLoading: false, error: null })),
  useTaskCategories: jest.fn(() => ({ data: [] })),
  useTaskTags: jest.fn(() => ({ data: [] })),
  useCreateTask: jest.fn(() => ({ mutate: createMutate, isPending: false })),
  useUpdateTask: jest.fn(() => ({ mutate: jest.fn(), isPending: false })),
  useDeleteTask: jest.fn(() => ({ mutateAsync: jest.fn(), isPending: false })),
}));
jest.mock('@/lib/hooks/use-is-mobile-viewport', () => ({ useIsMobileViewport: () => false }));

jest.mock('../task-carousel-view', () => ({
  TaskCarouselView: ({ tasks }: { tasks: TaskRow[] }) => (
    <ul>
      {tasks.map((t) => (
        <li key={t.id}>{t.title}</li>
      ))}
    </ul>
  ),
}));
jest.mock('../task-table-view', () => ({ TaskTableView: () => null }));
jest.mock('../task-list-view', () => ({ TaskListView: () => null }));
jest.mock('../task-kanban-view', () => ({ TaskKanbanView: () => null }));
jest.mock('../task-calendar-view', () => ({ TaskCalendarView: () => null }));
jest.mock('../task-archive', () => ({ TaskArchive: () => null }));
jest.mock('../task-detail-sheet', () => ({ TaskDetailSheet: () => null }));
jest.mock('../task-toolbar', () => ({ TaskToolbar: () => null }));
jest.mock('../category-manager-dialog', () => ({ CategoryManagerDialog: () => null }));
jest.mock('../task-undo', () => ({ TaskUndoButton: () => null }));
jest.mock('../quick-add-popover', () => ({
  QuickAddPopover: ({ onSubmit }: { onSubmit: (title: string, opts: object) => void }) => (
    <button onClick={() => onSubmit('Quick one', { priority: 'MEDIUM' })}>quick add</button>
  ),
}));

import { TasksClient } from '../tasks-client';

function makeTask(over: Partial<TaskRow>): TaskRow {
  return {
    id: 't1',
    title: 'Task',
    notes: null,
    status: '',
    done: false,
    thisWeek: false,
    priority: 'MEDIUM',
    type: null,
    dueDate: null,
    sortOrder: 0,
    customFields: null,
    categoryId: null,
    ownerId: 'u1',
    assigneeId: null,
    parentTaskId: null,
    householdId: 'hh-1',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    category: null,
    assignee: null,
    tags: [],
    shares: [],
    ...over,
  };
}

const shownTitles = () => screen.queryAllByRole('listitem').map((li) => li.textContent);
const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'This week' }));

describe('TasksClient — This week filter', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows ticked tasks and parents with an open ticked sub-task, and toggles back', () => {
    const sub = makeTask({ id: 's', thisWeek: true });
    loaded.tasks = [
      makeTask({ id: 'a', title: 'Ticked', thisWeek: true }),
      makeTask({ id: 'b', title: 'Unticked' }),
      makeTask({ id: 'c', title: 'Open sub ticked', children: [sub] }),
      makeTask({ id: 'd', title: 'Done sub ticked', children: [{ ...sub, done: true }] }),
    ];
    render(<TasksClient />);
    expect(shownTitles()).toHaveLength(4);

    toggle();
    expect(screen.getByRole('button', { name: 'This week' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(shownTitles()).toEqual(['Ticked', 'Open sub ticked']);

    toggle();
    expect(shownTitles()).toHaveLength(4);
  });

  it('explains an empty result', () => {
    loaded.tasks = [makeTask({ title: 'Unticked' })];
    render(<TasksClient />);

    toggle();

    expect(shownTitles()).toEqual([]);
    expect(screen.getByText('No open tasks marked for this week.')).toBeInTheDocument();
  });

  it('creates tasks ticked only while the filter is on', () => {
    loaded.tasks = [];
    render(<TasksClient />);

    fireEvent.click(screen.getByText('quick add'));
    expect(createMutate.mock.calls[0][0].thisWeek).toBeUndefined();

    toggle();
    fireEvent.click(screen.getByText('quick add'));
    expect(createMutate.mock.calls[1][0]).toMatchObject({ title: 'Quick one', thisWeek: true });
  });
});
