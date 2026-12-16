import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { GripVertical } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { Locale } from '@arkebraid/i18n';
import type { Task } from '@arkebraid/contracts';
import { blockingReasons, lifecycleKey, taskNumber } from './TaskHierarchy.js';
import { TaskLabelChips } from './TaskLabelPicker.js';
import { formatTaskInstant } from './taskInstant.js';
import './kanban-board.css';

type Lifecycle = Task['lifecycle'];
export const kanbanLifecycles = [
  'open',
  'in_progress',
  'done',
  'cancelled',
] as const satisfies readonly Lifecycle[];

export interface KanbanDestination {
  lifecycle: Lifecycle;
  anchor?: { id: string; side: 'before' | 'after' };
}

interface Props {
  tasks: Task[];
  busy: boolean;
  canDrop: (task: Task, target: KanbanDestination) => boolean;
  onDrop: (task: Task, target: KanbanDestination) => void;
  onOpen: (task: Task) => void;
  renderActions: (task: Task) => ReactNode;
  timezone?: string;
}

interface Drag {
  taskId: string;
  target: KanbanDestination | null;
}

function targetId(target: KanbanDestination) {
  return target.anchor
    ? `${target.anchor.side}-${target.anchor.id}`
    : `column-${target.lifecycle}`;
}

function revealInBoard(
  viewport: HTMLElement,
  element: HTMLElement,
  alignStart = false,
) {
  const frame = viewport.getBoundingClientRect();
  const bounds = element.getBoundingClientRect();
  const left = frame.left + viewport.clientLeft + 5;
  const right = frame.left + viewport.clientLeft + viewport.clientWidth - 5;
  if (alignStart || bounds.left < left)
    viewport.scrollBy({ left: bounds.left - left, behavior: 'auto' });
  else if (bounds.right > right)
    viewport.scrollBy({ left: bounds.right - right, behavior: 'auto' });
}

function DropSpot({
  task,
  side,
  isTarget,
}: {
  task: Task;
  side: 'before' | 'after';
  isTarget: boolean;
}) {
  const destination: KanbanDestination = {
    lifecycle: task.lifecycle,
    anchor: { id: task.id, side },
  };
  const id = targetId(destination);
  const { setNodeRef } = useDroppable({ id, data: { destination } });

  return (
    <span
      ref={setNodeRef}
      className={`kanban-drop-spot kanban-drop-${side}`}
      aria-hidden="true"
      data-testid={`kanban-drop-${id}`}
      data-kanban-target={id}
      data-current={isTarget}
    />
  );
}

function KanbanCard({
  task,
  busy,
  draggable,
  active,
  keyboardActive,
  target,
  helpId,
  onOpen,
  onKeyDown,
  onBlur,
  actions,
  timezone = 'UTC',
}: {
  task: Task;
  busy: boolean;
  draggable: boolean;
  active: boolean;
  keyboardActive: boolean;
  target: KanbanDestination | null;
  helpId: string;
  onOpen: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onBlur: () => void;
  actions: ReactNode;
  timezone?: string;
}) {
  const { t, i18n } = useTranslation(['kanban', 'tasks', 'errors']);
  const { setNodeRef, setActivatorNodeRef, listeners } = useDraggable({
    id: task.id,
    disabled: busy || keyboardActive || !draggable,
  });

  return (
    <li
      ref={setNodeRef}
      className="kanban-card"
      data-testid={`kanban-card-${task.id}`}
      data-dragging={active}
    >
      <DropSpot
        task={task}
        side="before"
        isTarget={
          target?.anchor?.id === task.id && target.anchor.side === 'before'
        }
      />
      <div className="kanban-card-heading">
        <button
          type="button"
          className="kanban-card-open"
          data-testid={`kanban-open-${task.id}`}
          data-kanban-open={task.id}
          onClick={onOpen}
        >
          <span className="task-number">
            #{taskNumber(i18n.language, task.number)}
          </span>
          <span className="task-row-title">{task.title}</span>
        </button>
        {(draggable || active) && (
          <button
            ref={setActivatorNodeRef}
            type="button"
            className="kanban-drag-handle"
            {...listeners}
            aria-describedby={helpId}
            aria-label={t('dragTask', { title: task.title })}
            aria-pressed={active}
            aria-disabled={busy || (keyboardActive && !active)}
            data-kanban-handle={task.id}
            data-testid={`kanban-drag-${task.id}`}
            onKeyDown={onKeyDown}
            onBlur={onBlur}
          >
            <GripVertical size={19} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="task-row-meta">
        <span className="task-assignee">
          {task.assignee?.display_name ?? t('tasks:unassigned')}
        </span>
        <TaskLabelChips labels={task.labels} />
        {task.parent_id && <span>{t('subtask')}</span>}
        {blockingReasons(task).map(([code]) => (
          <span className="task-trashed-tag" key={code}>
            {t(`errors:${code}`)}
          </span>
        ))}
      </div>
      {task.active_claim && (
        <div
          className="task-claim-meta"
          data-testid={`kanban-claim-meta-${task.id}`}
        >
          <span>
            {t('tasks:claimStartedAt', {
              time: formatTaskInstant(task.active_claim.acquired_at, {
                locale: i18n.language as Locale,
                timezone,
              }),
            })}
          </span>
          <span>
            {task.active_claim.last_progress_at !== null
              ? t('tasks:lastSavedAt', {
                  time: formatTaskInstant(task.active_claim.last_progress_at, {
                    locale: i18n.language as Locale,
                    timezone,
                  }),
                })
              : t('tasks:noSavedProgress')}
          </span>
        </div>
      )}
      {actions}
      <DropSpot
        task={task}
        side="after"
        isTarget={
          target?.anchor?.id === task.id && target.anchor.side === 'after'
        }
      />
    </li>
  );
}

function KanbanColumn({
  lifecycle,
  target,
  count,
  children,
}: {
  lifecycle: Lifecycle;
  target: KanbanDestination | null;
  count: number;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation(['kanban', 'tasks']);
  const labelId = useId();
  const destination: KanbanDestination = { lifecycle };
  const id = targetId(destination);
  const { setNodeRef } = useDroppable({ id, data: { destination } });

  return (
    <section
      ref={setNodeRef}
      className="kanban-column"
      aria-labelledby={labelId}
      data-testid={`kanban-${id}`}
      data-kanban-target={id}
      data-current={target?.lifecycle === lifecycle && !target.anchor}
    >
      <header className="kanban-column-heading">
        <h3 id={labelId} className={`status-pill status-${lifecycle}`}>
          {t(`tasks:${lifecycleKey[lifecycle]}`)}
        </h3>
        <span className="kanban-column-count" aria-hidden="true">
          {new Intl.NumberFormat(i18n.language).format(count)}
        </span>
      </header>
      {count === 0 ? (
        <p className="kanban-empty">{t('emptyColumn')}</p>
      ) : (
        <ol className="kanban-cards" role="list">
          {children}
        </ol>
      )}
    </section>
  );
}

export function KanbanBoard({
  tasks,
  busy,
  canDrop,
  onDrop,
  onOpen,
  renderActions,
  timezone = 'UTC',
}: Props) {
  const { t } = useTranslation(['kanban', 'tasks']);
  const helpId = useId();
  const boardId = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<string | null>(null);
  const [keyboard, setKeyboard] = useState<Drag | null>(null);
  const [pointer, setPointer] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const drag = keyboard ?? pointer;
  const activeTask = tasks.find((task) => task.id === drag?.taskId);
  const lanes = {
    open: tasks.filter((task) => task.lifecycle === 'open'),
    in_progress: tasks.filter((task) => task.lifecycle === 'in_progress'),
    done: tasks.filter((task) => task.lifecycle === 'done'),
    cancelled: tasks.filter((task) => task.lifecycle === 'cancelled'),
  } satisfies Record<Lifecycle, Task[]>;

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 7 },
    }),
  );

  useEffect(() => {
    const id = restoreFocus.current;
    const board = viewport.current;
    if (id === null || busy || !board) return;
    restoreFocus.current = null;
    const handle = board.querySelector<HTMLButtonElement>(
      `[data-kanban-handle="${id}"]`,
    );
    const open = board.querySelector<HTMLButtonElement>(
      `[data-kanban-open="${id}"]`,
    );
    const control = handle ?? open ?? board;
    if (document.activeElement === document.body)
      control.focus({ preventScroll: true });
    if (document.activeElement === control && control !== board)
      revealInBoard(board, control);
  }, [busy, keyboard, tasks]);

  function revealDestination(
    destination: KanbanDestination,
    alignStart = false,
  ) {
    const board = viewport.current;
    const id = targetId(destination);
    const target = board?.querySelector<HTMLElement>(
      `[data-kanban-target="${id}"]`,
    );
    if (!board || !target) return;
    revealInBoard(board, target, alignStart);
    if (!alignStart) {
      // Reveal the insertion marker or lane heading vertically. Keeping the
      // grip focused lets the next arrow key continue the same drag.
      const marker = destination.anchor ? target : target.firstElementChild;
      marker?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function validTarget(task: Task, candidate: KanbanDestination | undefined) {
    if (!candidate || busy) return null;
    const destination =
      candidate.lifecycle === task.lifecycle
        ? candidate
        : { lifecycle: candidate.lifecycle };
    return canDrop(task, destination) ? destination : null;
  }

  const detectCollision: CollisionDetection = (args) => {
    const task = tasks.find((item) => item.id === args.active.id);
    const rect = viewport.current?.getBoundingClientRect();
    const point = args.pointerCoordinates;
    if (
      !task ||
      !rect ||
      !point ||
      point.x < rect.left ||
      point.x > rect.right ||
      point.y < rect.top ||
      point.y > rect.bottom
    )
      return [];
    return pointerWithin(args).filter(({ id }) => {
      const container = args.droppableContainers.find((item) => item.id === id);
      return (
        validTarget(
          task,
          container?.data.current?.destination as KanbanDestination | undefined,
        ) !== null
      );
    });
  };

  function announceTarget(target: KanbanDestination | null) {
    if (!target) {
      setAnnouncement(t('noTarget'));
      return;
    }
    const label = t(`tasks:${lifecycleKey[target.lifecycle]}`);
    if (!target.anchor) {
      setAnnouncement(t('targetColumn', { column: label }));
      return;
    }
    const anchor = tasks.find((item) => item.id === target.anchor?.id);
    if (anchor)
      setAnnouncement(
        t(target.anchor.side === 'before' ? 'targetBefore' : 'targetAfter', {
          title: anchor.title,
          column: label,
        }),
      );
  }

  function pointerStart({ active }: DragStartEvent) {
    const task = tasks.find((item) => item.id === active.id);
    if (!task || busy) return;
    setPointer({ taskId: task.id, target: null });
    setAnnouncement(t('pickedUp', { title: task.title }));
  }

  function pointerOver({ active, over }: DragOverEvent) {
    const task = tasks.find((item) => item.id === active.id);
    if (!task) return;
    const target = validTarget(
      task,
      over?.data.current?.destination as KanbanDestination | undefined,
    );
    setPointer({ taskId: task.id, target });
    announceTarget(target);
  }

  function finish(task: Task, target: KanbanDestination | null) {
    if (target) {
      setAnnouncement(t('moveRequested', { title: task.title }));
      onDrop(task, target);
    } else setAnnouncement(t('cancelled'));
  }

  function pointerEnd({ active, over }: DragEndEvent) {
    setPointer(null);
    const task = tasks.find((item) => item.id === active.id);
    if (task)
      finish(
        task,
        validTarget(
          task,
          over?.data.current?.destination as KanbanDestination | undefined,
        ),
      );
  }

  function chooseWithKeyboard(
    task: Task,
    current: KanbanDestination | null,
    key: string,
  ) {
    const lifecycle = current?.lifecycle ?? task.lifecycle;
    const step = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      for (
        let index = kanbanLifecycles.indexOf(lifecycle) + step;
        index >= 0 && index < kanbanLifecycles.length;
        index += step
      ) {
        const column = kanbanLifecycles[index];
        if (!column) break;
        if (column === task.lifecycle) return null;
        const destination = validTarget(task, { lifecycle: column });
        if (destination) return destination;
      }
    } else if (lifecycle === task.lifecycle) {
      const lane = lanes[lifecycle];
      const sourceIndex = lane.findIndex((item) => item.id === task.id);
      const anchorId = current?.anchor?.id ?? task.id;
      for (
        let index = lane.findIndex((item) => item.id === anchorId) + step;
        index >= 0 && index < lane.length;
        index += step
      ) {
        const candidate = lane[index];
        if (!candidate) break;
        if (candidate.id === task.id) return null;
        const destination = validTarget(task, {
          lifecycle,
          anchor: {
            id: candidate.id,
            side: index < sourceIndex ? 'before' : 'after',
          },
        });
        if (destination) return destination;
      }
    }
    return current;
  }

  function keyDown(event: KeyboardEvent<HTMLButtonElement>, task: Task) {
    if (pointer || busy || (keyboard && keyboard.taskId !== task.id)) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      if (keyboard) {
        setKeyboard(null);
        restoreFocus.current = task.id;
        finish(task, validTarget(task, keyboard.target ?? undefined));
      } else {
        setKeyboard({ taskId: task.id, target: null });
        setAnnouncement(t('pickedUp', { title: task.title }));
      }
      return;
    }
    if (!keyboard) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setKeyboard(null);
      setAnnouncement(t('cancelled'));
      if (viewport.current) {
        revealDestination({ lifecycle: task.lifecycle }, true);
        event.currentTarget.scrollIntoView({
          block: 'nearest',
          inline: 'nearest',
        });
      }
      return;
    }
    if (
      !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)
    )
      return;
    event.preventDefault();
    const destination = chooseWithKeyboard(task, keyboard.target, event.key);
    if (destination === keyboard.target) return;
    setKeyboard({ taskId: task.id, target: destination });
    announceTarget(destination);
    revealDestination(destination ?? { lifecycle: task.lifecycle });
  }

  const draggableIds = new Set(
    tasks
      .filter(
        (task) =>
          kanbanLifecycles.some(
            (lifecycle) =>
              lifecycle !== task.lifecycle && canDrop(task, { lifecycle }),
          ) ||
          lanes[task.lifecycle].some(
            (anchor) =>
              anchor.id !== task.id &&
              (canDrop(task, {
                lifecycle: task.lifecycle,
                anchor: { id: anchor.id, side: 'before' },
              }) ||
                canDrop(task, {
                  lifecycle: task.lifecycle,
                  anchor: { id: anchor.id, side: 'after' },
                })),
          ),
      )
      .map((task) => task.id),
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={detectCollision}
      accessibility={{
        announcements: {
          onDragStart: () => undefined,
          onDragOver: () => undefined,
          onDragEnd: () => undefined,
          onDragCancel: () => undefined,
        },
        screenReaderInstructions: { draggable: '' },
        restoreFocus: false,
      }}
      onDragStart={pointerStart}
      onDragOver={pointerOver}
      onDragEnd={pointerEnd}
      onDragCancel={() => {
        setPointer(null);
        setAnnouncement(t('cancelled'));
      }}
    >
      <div className="kanban-layout">
        {draggableIds.size > 0 && (
          <p id={helpId} className="kanban-keyboard-help">
            {t('keyboardHelp')}
          </p>
        )}
        <nav
          className="kanban-column-navigation"
          aria-label={t('columnNavigation')}
          data-testid="kanban-column-navigation"
        >
          {kanbanLifecycles.map((lifecycle) => {
            const column = t(`tasks:${lifecycleKey[lifecycle]}`);
            return (
              <button
                key={lifecycle}
                className="button button-secondary"
                type="button"
                aria-controls={boardId}
                aria-label={t('showColumn', { column })}
                data-testid={`kanban-jump-${lifecycle}`}
                onClick={() => revealDestination({ lifecycle }, true)}
              >
                {column}
              </button>
            );
          })}
        </nav>
        <div
          ref={viewport}
          id={boardId}
          className="kanban-scroll"
          role="region"
          tabIndex={0}
          aria-label={t('board')}
          data-testid="kanban-board"
          onFocusCapture={(event) => {
            if (
              event.target instanceof HTMLElement &&
              event.target !== event.currentTarget
            ) {
              revealInBoard(event.currentTarget, event.target);
            }
          }}
        >
          <div className="kanban-columns">
            {kanbanLifecycles.map((lifecycle) => (
              <KanbanColumn
                key={lifecycle}
                lifecycle={lifecycle}
                target={drag?.target ?? null}
                count={lanes[lifecycle].length}
              >
                {lanes[lifecycle].map((task) => (
                  <KanbanCard
                    key={task.id}
                    task={task}
                    busy={busy}
                    draggable={draggableIds.has(task.id)}
                    active={drag?.taskId === task.id}
                    keyboardActive={keyboard !== null}
                    target={drag?.target ?? null}
                    helpId={helpId}
                    onOpen={() => onOpen(task)}
                    onKeyDown={(event) => keyDown(event, task)}
                    onBlur={() => {
                      if (keyboard?.taskId === task.id) {
                        setKeyboard(null);
                        setAnnouncement(t('cancelled'));
                      }
                    }}
                    actions={renderActions(task)}
                    timezone={timezone}
                  />
                ))}
              </KanbanColumn>
            ))}
          </div>
        </div>
      </div>
      <span role="status" className="sr-only">
        {announcement}
      </span>
      {createPortal(
        <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }}>
          {pointer && activeTask && (
            <div className="kanban-preview" aria-hidden="true">
              {activeTask.title}
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
