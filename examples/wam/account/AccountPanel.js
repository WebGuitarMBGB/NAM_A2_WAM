import {SETTINGS_ORDER} from '../SettingsView.js';
import {actionsRow, button, createDialog} from './dialogs.js';

// Topbar account control (#accountPanel): "Sign in" for guests, an avatar
// chip once signed in, and the Account section of the settings dialog
// (identity, sign out, the first and last name form), which the chip opens. Sign-in and sign-up are one flow: email -> link by
// mail, the name being asked on the link's page for a new account. The link,
// opened on this computer, signs in another tab which notifies this one via
// BroadcastChannel.

// "Gui Besse" -> "GB"; without both names, from the email's local part.
export const initials = ({firstName = '', lastName = '', email = ''} = {}) => {
  const first = [...firstName.trim()][0], last = [...lastName.trim()][0];
  if (first && last) return (first + last).toUpperCase();
  const words = email.split('@')[0].split(/[._+-]+/u).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
};

export const displayName = (user) => user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.email || '';
const NAME_MAX = 50; // User::NAME_MAX

const element = (tag, className = '', text = '') => Object.assign(document.createElement(tag), {className, textContent: text});

export default class AccountPanel {
  constructor({account, settings, root = document}) {
    this.account = account;
    this.api = account.api;
    this.settings = settings;
    this.$ = (id) => root.getElementById(id);
    this.panel = this.$('accountPanel');
  }

  attach() {
    this.panel.hidden = false;
    this.$('accountSignIn').onclick = () => this.openSignIn();
    this.$('accountChip').onclick = () => this.settings.open('account');
    this.settings.addSection({id: 'account', label: 'Account', icon: 'user', order: SETTINGS_ORDER.account, render: (container) => this.renderSection(container)});
    this.account.addEventListener('change', () => {
      this.render();
      if (this.account.signedIn) this.signInDialog?.close();
      this.settings.refresh('account');
    });
    this.account.addEventListener('profile', () => { this.render(); this.settings.refresh('account'); });
    this.render();
  }

  render() {
    const user = this.account.user;
    this.$('accountSignIn').hidden = Boolean(user);
    this.$('accountChip').hidden = !user;
    this.$('accountName').textContent = displayName(user);
    this.$('accountEmail').textContent = user?.email || '';
    this.$('accountAvatar').textContent = user ? initials(user) : '';
    this.$('accountChip').title = user ? `Account: ${user.email}` : 'Account';
  }

  // After the sign-in dialog closes, focus the visible topbar control, unless
  // the settings dialog is still open underneath.
  restoreFocus() {
    if (document.querySelector('dialog[open]')) return;
    this.$(this.account.signedIn ? 'accountChip' : 'accountSignIn').focus();
  }

  renderSection(container) {
    const user = this.account.user;
    const heading = element('h3', '', 'Account');
    const intro = element('p', 'host-help', user
      ? 'Presets, favorites and preferences are saved to your account and available on every device.'
      : 'Sign in to keep presets, favorites and preferences on every device. No password: we email you a link.');

    const identity = element('div', 'account-identity');
    const avatar = element('span', 'account-avatar', user ? initials(user) : '');
    avatar.setAttribute('aria-hidden', 'true');
    if (!user) {
      const icon = document.createElement('tl-icon');
      icon.setAttribute('name', 'user');
      avatar.append(icon);
    }
    const text = document.createElement('span');
    // Signed in, the name and the email; a guest is told where their work stays.
    text.append(element('strong', '', user ? displayName(user) : 'Guest'),
      element('span', 'account-local', user ? user.email : 'Stored in this browser only'));
    const error = element('p', 'host-help error');
    error.setAttribute('role', 'alert');
    const action = document.createElement('tl-button');
    if (user) {
      // Full size and red so leaving the account is easy to find.
      action.textContent = 'Sign out';
      action.setAttribute('variant', 'danger');
      action.setAttribute('icon', 'signOut');
      action.classList.add('account-sign-out');
      action.onclick = async () => {
        action.disabled = true; error.textContent = '';
        try { await this.signOut(); } catch (failure) { error.textContent = failure.message; action.disabled = false; }
      };
    } else {
      action.setAttribute('size', 'sm');
      action.textContent = 'Sign in';
      action.setAttribute('variant', 'primary');
      action.setAttribute('icon', 'user');
      action.onclick = () => this.openSignIn();
    }
    identity.append(avatar, text, action);
    container.append(heading, intro, identity, error);
    if (user) container.append(this.nameForm(user));
  }

  // First and last name, both required, saved in place.
  nameForm(user) {
    const form = element('form', 'account-name-form');
    form.setAttribute('aria-label', 'Your name');
    const field = (key, label, value, autocomplete) => {
      const input = Object.assign(document.createElement('input'), {id: `account-${key}-name`, name: key, required: true, maxLength: NAME_MAX, autocomplete, value: value || ''});
      const wrapper = element('div', 'account-name-field');
      wrapper.append(Object.assign(document.createElement('label'), {htmlFor: input.id, textContent: label}), input);
      form.append(wrapper);
      return input;
    };
    const first = field('first', 'First name', user.firstName, 'given-name');
    const last = field('last', 'Last name', user.lastName, 'family-name');
    // Saving re-renders the section (profile event): the new form says so.
    const status = element('p', 'host-help', this.nameSaved ? 'Saved.' : '');
    this.nameSaved = false;
    status.setAttribute('role', 'status');
    const save = button('Save', {type: 'submit', primary: true});
    const footer = element('div', 'account-name-footer');
    footer.append(status, save);
    form.append(footer);
    form.onsubmit = async (event) => {
      event.preventDefault();
      save.disabled = true; status.classList.remove('error');
      try {
        this.nameSaved = true;
        await this.account.updateProfile({firstName: first.value.trim(), lastName: last.value.trim()});
        status.textContent = 'Saved.'; // same name: no re-render, this form stays
      } catch (failure) {
        status.textContent = failure.message; status.classList.add('error');
      } finally {
        this.nameSaved = false;
        save.disabled = false;
      }
    };
    return form;
  }

  // reason: why the rack asks (e.g. saving a preset), shown above the form.
  // Resolves when the dialog closes: true once signed in, false if cancelled.
  openSignIn({reason = ''} = {}) {
    const {dialog, body, id} = createDialog({title: 'Sign in or create an account', eyebrow: 'Account', className: 'sign-in-dialog'});
    this.signInDialog = dialog;
    const closed = new Promise((resolve) => dialog.addEventListener('close', () => {
      if (this.signInDialog === dialog) this.signInDialog = null;
      this.restoreFocus();
      resolve(this.account.signedIn);
    }, {once: true}));
    const message = document.createElement('p');
    message.className = 'host-help';
    message.setAttribute('role', 'status');
    message.setAttribute('aria-live', 'polite');
    const error = document.createElement('p');
    error.className = 'host-help error';
    error.setAttribute('role', 'alert');

    const field = (label, input) => {
      const element = document.createElement('label');
      element.htmlFor = input.id;
      element.textContent = label;
      return [element, input];
    };
    const cancel = () => { const close = button('Cancel'); close.onclick = () => dialog.close(); return close; };

    const emailForm = document.createElement('form');
    const email = Object.assign(document.createElement('input'), {id: `${id}-email`, type: 'email', required: true, autocomplete: 'email', maxLength: 254});
    const send = button('Send link', {type: 'submit', primary: true});
    emailForm.append(...field('Email', email), actionsRow(cancel(), send));

    // After sending, the dialog waits: the link opened in another tab signs
    // in over BroadcastChannel, and the 'change' listener closes it.
    const waiting = document.createElement('div');
    waiting.hidden = true;
    const back = button('Use another email');
    back.onclick = () => { waiting.hidden = true; emailForm.hidden = false; message.textContent = ''; error.textContent = ''; email.focus(); };
    waiting.append(actionsRow(back, cancel()));

    emailForm.onsubmit = async (event) => {
      event.preventDefault();
      send.disabled = true; error.textContent = '';
      try {
        const result = await this.api.requestSignIn(email.value.trim());
        message.textContent = `${result.message} Open it on this computer: this window closes once you are signed in.`;
        emailForm.hidden = true; waiting.hidden = false; back.focus();
      } catch (failure) { error.textContent = failure.message; }
      finally { send.disabled = false; }
    };

    const intro = document.createElement('p');
    intro.className = 'host-help';
    intro.textContent = `${reason ? `${reason} ` : ''}No password: we email you a sign-in link. New addresses get an account automatically.`;
    body.append(intro, emailForm, waiting, message, error);
    dialog.showModal();
    email.focus();
    return closed;
  }

  // The rack itself reports the sign-out (index.js resets it to the guest state).
  async signOut() {
    await this.api.signOut();
    this.account.setUser(null, {announce: true});
  }
}
