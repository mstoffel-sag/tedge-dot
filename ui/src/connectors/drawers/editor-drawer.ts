import { DestroyRef, Directive, ElementRef, HostListener, Injectable, OnInit, afterEveryRender, computed, inject, signal, type Type } from '@angular/core';
import { BottomDrawerRef, BottomDrawerService, ModalService, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { emitToml, type Config } from '../../generated/config-builder';
import { type FileCheckOptions, type FileChecks, checkFile } from '../../shared/file-checks';
import type { LibraryCatalog } from '../../shared/libraries';
import type { FileKind } from '../../shared/naming';
import { linkSecurity } from '../../shared/opcua-security';
import { emitLibraryToml, sameConfig } from '../../shared/toml-write';
import { FormState } from '../form-parts';

// The editor's bottom drawers (design.md "Drawers"): Connector settings, Device settings, Library
// settings, Add device and a point's. Each opens with BottomDrawerService, as the Codex describes, with
// what it needs in `initialState`, and gives its result back through `result`, which it resolves on
// Apply; the editor then writes it as one edit. A click outside doesn't close a drawer. Escape does,
// after asking when changes are not applied, unless a confirmation is open over it: then Escape
// belongs to the confirmation. An open drawer takes the focus on its first field and, closed, gives
// it back to the control that opened it: the bottom drawer does neither. In the settings drawers,
// each section's title sits on the left of its fields (`tdot-drawer-section`).

/** A drawer of the editor: `result` resolves with what Apply gives, or undefined. */
@Directive()
export abstract class EditorDrawer<R> {
  protected readonly ref = inject<BottomDrawerRef<unknown>>(BottomDrawerRef);
  protected readonly modal = inject(ModalService);
  private settle!: (value: R | undefined) => void;
  /** Resolves on Apply with the drawer's result, on Cancel, Escape or navigation with undefined. */
  readonly result = new Promise<R | undefined>(resolve => (this.settle = resolve));
  /** initialState: puts the focus back when the drawer closes, in place of the control that opened it. */
  returnFocus?: () => void;

  constructor() {
    this.ref.onClosed$.subscribe(() => this.settle(undefined));
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    inject(DestroyRef).onDestroy(() => {
      if (!host.contains(document.activeElement) && document.activeElement !== document.body) {
        return;
      }
      if (this.returnFocus) {
        this.returnFocus();
      } else if (opener?.isConnected) {
        opener.focus({ preventScroll: true });
      }
    });
    // The first field can come later, such as Browse server's once the namespace files are listed: until
    // then a button holds the focus, and the field takes it when it shows, unless the user moved on.
    let holder: HTMLElement | undefined;
    const firstField = afterEveryRender(() => {
      const active = document.activeElement;
      if (host.contains(active) && active !== holder) {
        firstField.destroy();
        return;
      }
      const shown = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)].find(e => e.offsetParent);
      const field = shown('input:not([type="hidden"]):enabled, select:enabled, textarea:enabled');
      if (field) {
        field.focus({ preventScroll: true });
        firstField.destroy();
      } else if (!holder) {
        holder = shown('button:enabled, a[href]');
        holder?.focus({ preventScroll: true });
      }
    });
  }

  /** Whether the drawer holds changes that Apply would give and Cancel drops. */
  protected abstract unapplied(): boolean;

  protected finish(value: R): void {
    this.settle(value);
    void this.ref.close();
  }

  cancel(): void {
    this.settle(undefined);
    void this.ref.close();
  }

  @HostListener('document:keydown.escape', ['$event'])
  async onEscape(event: Event): Promise<void> {
    // A confirmation over the drawer, or a drawer over this one, has the key.
    if (document.body.classList.contains('modal-open') || !this.ref.isTop()) {
      return;
    }
    event.preventDefault();
    if (!this.unapplied() || (await this.confirmDrop())) {
      this.cancel();
    }
  }

  private confirmDrop(): Promise<boolean> {
    return this.modal
      .confirm(gettext('Drop the changes?'), gettext('The changes in this drawer are not applied yet.'), Status.WARNING, {
        ok: gettext('Drop changes'),
        cancel: gettext('Keep editing'),
      })
      .then(ok => ok !== false)
      .catch(() => false);
  }
}

/** What a settings drawer gets: the file's config, checked as the host checks it. */
export interface SettingsInput {
  config: Config;
  kind: FileKind;
  checkOptions?: FileCheckOptions;
  catalog?: LibraryCatalog;
}

/**
 * A settings drawer: a working copy of the file's config with its own FormState, checked as the
 * user types. Apply gives the copy back; the copy's errors stay at its fields.
 */
@Directive()
export abstract class SettingsDrawer extends EditorDrawer<Config> implements OnInit, SettingsInput {
  readonly state = inject(FormState);
  // initialState
  config: Config = {};
  kind: FileKind = 'connector';
  checkOptions?: FileCheckOptions;
  catalog?: LibraryCatalog;

  readonly copy = signal<Config>({});
  readonly checks = computed<FileChecks>(() => {
    const copy = this.copy();
    const text = this.kind === 'library' ? emitLibraryToml(copy) : emitToml(copy);
    return checkFile(this.kind, text, this.checkOptions ?? {});
  });
  constructor() {
    super();
    this.state.bind({
      config: () => this.copy(),
      problems: () => this.checks().fields,
      apply: next => this.copy.set(next),
      adjust: (next, path) => this.adjusted(next, path),
    });
  }

  ngOnInit(): void {
    this.copy.set(structuredClone(this.config));
  }

  /** Whether the file has no protocol: one that is chosen replaces nothing then (`withProtocol`). */
  get lacksProtocol(): boolean {
    return !this.config[this.kind]?.protocol;
  }

  /** The copy after the field at `path` was set, with what follows from it. */
  protected adjusted(next: Config, path: string): Config {
    return linkSecurity(next, path);
  }

  protected unapplied(): boolean {
    return !sameConfig(this.copy(), this.config);
  }

  apply(): void {
    this.finish(this.copy());
  }
}

/** Opens the editor's drawers with the options every one of them uses. */
@Injectable({ providedIn: 'root' })
export class EditorDrawersService {
  private readonly drawers = inject(BottomDrawerService);
  private readonly refs = signal<readonly BottomDrawerRef<unknown>[]>([]);
  /** Whether a drawer of the editor is open: the editor behind it leaves the keyboard to it. */
  readonly isOpen = computed(() => this.refs().length > 0);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  open<C extends EditorDrawer<any>>(component: Type<C>, initialState: Partial<C>): C['result'] {
    const ref = this.drawers.openDrawer(component, { initialState, disableClickOutside: true, closeOnEscape: false });
    this.refs.update(refs => [...refs, ref as BottomDrawerRef<unknown>]);
    const result = ref.instance.result;
    void result.finally(() => this.refs.update(refs => refs.filter(r => r !== ref)));
    return result;
  }

  /** Closes the open drawers without applying them: they belong to a file that isn't shown any more. */
  closeAll(): void {
    for (const ref of [...this.refs()].reverse()) {
      void ref.close();
    }
  }
}
