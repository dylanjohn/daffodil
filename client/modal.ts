// A small promise-based password modal built on the native <dialog> element.
// Two shapes: a single-field prompt (unlock) and a two-field confirm (set).

export interface PasswordPromptOptions {
  title: string;
  message?: string;
  confirm?: boolean; // show a second "confirm password" field
  submitLabel?: string;
  error?: string; // pre-filled error (e.g. after a wrong attempt)
}

let dialog: HTMLDialogElement | null = null;
let els: {
  title: HTMLElement;
  message: HTMLElement;
  form: HTMLFormElement;
  pw1: HTMLInputElement;
  pw2: HTMLInputElement;
  confirmRow: HTMLElement;
  error: HTMLElement;
  submit: HTMLButtonElement;
} | null = null;

function build(): void {
  const d = document.createElement('dialog');
  d.className = 'pw-modal';
  d.innerHTML = `
    <form method="dialog" class="pw-form">
      <h2 class="pw-title"></h2>
      <p class="pw-message"></p>
      <input class="pw-input pw-input1" type="password" autocomplete="off"
             placeholder="Password" aria-label="Password" />
      <div class="pw-confirm-row">
        <input class="pw-input pw-input2" type="password" autocomplete="off"
               placeholder="Confirm password" aria-label="Confirm password" />
      </div>
      <p class="pw-error" aria-live="polite"></p>
      <div class="pw-actions">
        <button type="button" class="pw-cancel" value="cancel">Cancel</button>
        <button type="submit" class="pw-submit">Unlock</button>
      </div>
    </form>`;
  document.body.appendChild(d);
  els = {
    title: d.querySelector('.pw-title') as HTMLElement,
    message: d.querySelector('.pw-message') as HTMLElement,
    form: d.querySelector('.pw-form') as HTMLFormElement,
    pw1: d.querySelector('.pw-input1') as HTMLInputElement,
    pw2: d.querySelector('.pw-input2') as HTMLInputElement,
    confirmRow: d.querySelector('.pw-confirm-row') as HTMLElement,
    error: d.querySelector('.pw-error') as HTMLElement,
    submit: d.querySelector('.pw-submit') as HTMLButtonElement,
  };
  (d.querySelector('.pw-cancel') as HTMLButtonElement).addEventListener('click', () => {
    d.returnValue = 'cancel';
    d.close();
  });
  dialog = d;
}

/** Resolves to the entered password, or null if the user cancelled. */
export function promptPassword(opts: PasswordPromptOptions): Promise<string | null> {
  if (!dialog || !els) build();
  const d = dialog as HTMLDialogElement;
  const e = els as NonNullable<typeof els>;

  e.title.textContent = opts.title;
  e.message.textContent = opts.message ?? '';
  e.message.style.display = opts.message ? '' : 'none';
  e.confirmRow.style.display = opts.confirm ? '' : 'none';
  e.submit.textContent = opts.submitLabel ?? (opts.confirm ? 'Set password' : 'Unlock');
  e.error.textContent = opts.error ?? '';
  e.pw1.value = '';
  e.pw2.value = '';

  return new Promise((resolve) => {
    const onSubmit = (ev: Event): void => {
      ev.preventDefault();
      const p1 = e.pw1.value;
      if (!p1) {
        e.error.textContent = 'Enter a password.';
        return;
      }
      if (opts.confirm && p1 !== e.pw2.value) {
        e.error.textContent = 'Passwords do not match.';
        e.pw2.focus();
        return;
      }
      cleanup();
      d.close();
      resolve(p1);
    };
    const onClose = (): void => {
      // Fires for cancel button, Escape, or backdrop dismiss.
      cleanup();
      resolve(null);
    };
    function cleanup(): void {
      e.form.removeEventListener('submit', onSubmit);
      d.removeEventListener('close', onClose);
    }
    e.form.addEventListener('submit', onSubmit);
    d.addEventListener('close', onClose);

    d.returnValue = '';
    d.showModal();
    e.pw1.focus();
  });
}
