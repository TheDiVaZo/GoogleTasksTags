import { Icons } from './icons';

export interface AuthBannerProps {
  mode: 'auth_required' | 'config_error' | 'api_error';
  message: string;
  onSignIn: () => void;
  onRetry: () => void;
}

export function createAuthBanner(props: AuthBannerProps): HTMLElement {
  const card = document.createElement('div');
  card.className = 'gtt-auth-card';

  const iconWrap = document.createElement('div');
  iconWrap.className = 'gtt-auth-icon';
  iconWrap.appendChild(Icons.labelTag(28));
  card.appendChild(iconWrap);

  const title = document.createElement('h2');
  title.className = 'gtt-auth-title';
  title.textContent =
    props.mode === 'auth_required'
      ? 'Подключите Google Tasks API'
      : props.mode === 'config_error'
        ? 'Требуется настройка OAuth2'
        : 'Не удалось загрузить задачи';
  card.appendChild(title);

  const desc = document.createElement('p');
  desc.className = 'gtt-auth-desc';
  desc.textContent = props.message;
  card.appendChild(desc);

  const actions = document.createElement('div');
  actions.className = 'gtt-auth-actions';

  if (props.mode === 'auth_required') {
    const signInBtn = document.createElement('button');
    signInBtn.type = 'button';
    signInBtn.className = 'gtt-btn gtt-btn-primary';
    signInBtn.textContent = 'Войти через Google';
    signInBtn.addEventListener('click', props.onSignIn);
    actions.appendChild(signInBtn);
  } else {
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'gtt-btn gtt-btn-primary';
    retryBtn.textContent = 'Повторить';
    retryBtn.addEventListener('click', props.onRetry);
    actions.appendChild(retryBtn);
  }

  card.appendChild(actions);
  return card;
}
