import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

const compactDetailQuery = '(max-width: 1199px)';

function subscribe(onChange: () => void) {
  const media = matchMedia(compactDetailQuery);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

export function useCompactTaskDetail() {
  return useSyncExternalStore(
    subscribe,
    () => matchMedia(compactDetailQuery).matches,
  );
}

export function TaskDetailPanel({
  children,
  compact,
  label,
  taskId,
  onDismiss,
}: {
  children: ReactNode;
  compact: boolean;
  label: string;
  taskId: string;
  onDismiss: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    const focused = document.activeElement;
    if (dialog.open) dialog.close();
    if (compact) dialog.showModal();
    else dialog.show();
    if (focused instanceof HTMLElement && dialog.contains(focused)) {
      focused.focus({ preventScroll: true });
    }
  }, [compact]);

  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    dialog.querySelector('.task-detail-content')?.scrollTo(0, 0);
    dialog.querySelector<HTMLElement>('.task-detail > .back-link')?.focus();
  }, [taskId]);

  function constrainTab(event: KeyboardEvent<HTMLDialogElement>) {
    if (!compact || event.key !== 'Tab') return;
    const controls = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, a[href], summary, [tabindex]',
      ),
    ).filter(
      (control) =>
        control.tabIndex >= 0 &&
        !control.matches(':disabled') &&
        control.getClientRects().length > 0,
    );
    const current = event.shiftKey ? controls[0] : controls.at(-1);
    const destination = event.shiftKey ? controls.at(-1) : controls[0];
    if (current === document.activeElement && destination) {
      event.preventDefault();
      destination.focus();
    }
  }

  return (
    <dialog
      ref={panel}
      className="task-detail-panel"
      data-testid="task-detail-dialog"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onKeyDown={constrainTab}
    >
      {children}
    </dialog>
  );
}
