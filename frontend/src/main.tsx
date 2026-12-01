import { t } from './i18n';
import { useTranslation } from 'react-i18next';
import { PublicShell, Landing } from './components/PublicSite';
import Setup from './components/Setup';
import { ConfirmationProvider } from './components/Confirmation';
import {
  Component,
  StrictMode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BrowserRouter,
  Link,
  matchRoutes,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { X } from 'lucide-react';
import { useWorkspaceSession } from './useWorkspaceSession';
import { useArrowNavigation } from './useArrowNavigation';
import { BrowserStorageError } from './browser-bootstrap';
import { AppContext, WorkspaceConcealed } from './context';
import { MatchActivity } from './match-activity';
import Library from './components/Library';
import Viewer from './components/Viewer';
import WorkspaceShell from './components/WorkspaceShell';
import { Account, Admin } from './components/Settings';
import AuthPage from './components/AuthPage';
import { EmailOnboarding, VerifyEmail } from './components/AccountEmail';
import AuthFrame from './components/AuthFrame';
import { AccountLinkDetails } from './components/AccountLinks';
import Recover from './components/Recover';
import { StepUpProvider } from './components/StepUp';
import { authPath, authReturnPath } from './auth-navigation';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import './styles.css';
import './workspace.css';
import './brand.css';
import './public.css';
import './member.css';
import './member-controls.css';
import './viewer-layout.css';
import './viewer-presentation.css';
import './components/auth.css';
import './components/account-security.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import './ui.css';

const adminRoute = { path: '/admin' };
const isAdminPage = (pathname: string) => matchRoutes([adminRoute], pathname) !== null;

class Boundary extends Component<{ children: ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <main className="fatal">
        <h1>{t('Something went wrong.')}</h1>
        <p>{t('Reload the page to reopen your review room.')}</p>
        <a className="button primary" href="/">
          {t('Return to library')}
        </a>
      </main>
    ) : (
      this.props.children
    );
  }
}
function App() {
  useTranslation();
  const navigate = useNavigate();
  const [theme, setTheme] = useState(() => {
    try {
      const requested = new URLSearchParams(window.location.search).get('theme');
      return requested === 'light' ||
        (requested !== 'dark' && localStorage.getItem('theme') === 'light')
        ? 'light'
        : 'dark';
    } catch {
      return 'light';
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('theme', theme);
    } catch {}
  }, [theme]);
  const {
    workspace,
    concealed,
    error,
    retry,
    viewerRevision,
    toast,
    setToast,
    selfRecovery,
    canCopyRecovery,
    clearSelfRecovery,
    takeRecoveryHandoff,
    continuingEnrollment,
    captureSessionVersion,
    refresh,
    isAdminAvailable,
    signOut,
  } = useWorkspaceSession();
  const auth = workspace?.auth;
  const config = workspace?.config;
  const faceitIdentity = auth?.user?.identities?.find(
    (identity) => identity.provider === 'faceit',
  )?.subject;
  const steamIdentity = auth?.user?.identities?.find(
    (identity) => identity.provider === 'steam',
  )?.subject;
  const libraryContext = JSON.stringify([
    auth?.user?.id,
    auth?.user?.csrf,
    faceitIdentity,
    steamIdentity,
  ]);
  const activity = useMemo(() => new MatchActivity(), [libraryContext]);
  const location = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(''), 8000);
      return () => clearTimeout(t);
    }
  }, [toast]);
  useArrowNavigation();
  const errorHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (error) errorHeading.current?.focus({ preventScroll: true });
  }, [error]);
  const unavailable = error ? (
    <main className="fatal">
      <h1 ref={errorHeading} tabIndex={-1}>
        {t(
          error instanceof BrowserStorageError
            ? 'Browser storage unavailable'
            : 'Connection unavailable',
        )}
      </h1>
      <p role="alert">{t(error.message)}</p>
      <button className="button primary" onClick={retry}>
        {t('Retry')}
      </button>
    </main>
  ) : (
    <main className="fatal">
      <p>{t('Opening your review room…')}</p>
    </main>
  );
  if (!workspace || !config || !auth) return unavailable;
  const { user, session } = auth;
  const viewerIdentity = (user?.id ?? 'visitor-' + workspace?.guestView) + ':' + viewerRevision;
  const path = location.pathname.replace(/\/$/, '') || '/';
  const authRoute = ['/login', '/register'].includes(path);
  const accountRoute = path === '/library' || isAdminPage(path) || path.startsWith('/account');
  const enroll = session.stage === 'enroll';
  const recovery = path === '/recover';
  const emailVerification = path === '/verify-email';
  const emailOnboarding = user?.profile_required || user?.email_verification_required;
  const onboardingReturn =
    path === '/account' || authRoute ? new URLSearchParams(location.search).get('returnTo') : null;
  const privateGate = !user && (!config.public_access || accountRoute);
  const publicSurface = path === '/' && session.stage === 'anonymous';
  const guestPath = path + location.search + (recovery || emailVerification ? '' : location.hash);
  const appearance = { theme, toggleTheme: () => setTheme(theme === 'dark' ? 'light' : 'dark') };
  const workspaceView = (
    <AppContext.Provider
      value={{
        user,
        session,
        verifiedSessionVersion: workspace.verifiedSessionVersion,
        captureSessionVersion,
        config,
        refresh,
        isAdminAvailable,
        signOut,
        notify: setToast,
        signIn: () =>
          navigate(authPath('login', publicSurface ? '/library' : guestPath), {
            state: { authFrom: guestPath },
          }),
      }}
    >
      <ConfirmationProvider identity={user?.id}>
        <StepUpProvider>
          <a className="skip-link" href="#main">
            {t('Skip to content')}
          </a>
          {selfRecovery &&
          session.stage === 'anonymous' &&
          selfRecovery.anonymousId === session.anonymous_id &&
          selfRecovery.expiresAt > performance.now() ? (
            <AuthFrame {...appearance}>
              <section aria-labelledby="self-recovery-title">
                <header className="auth-intro">
                  <h1 id="self-recovery-title">
                    {t('Recovery link for {{v0}}', { v0: selfRecovery.username })}
                  </h1>
                </header>
                <AccountLinkDetails
                  kind="recovery"
                  code={selfRecovery.code}
                  canCopy={canCopyRecovery}
                  close={() => {
                    clearSelfRecovery();
                    navigate(authPath('login', guestPath), { replace: true });
                  }}
                />
              </section>
            </AuthFrame>
          ) : config.setup_required ? (
            path === '/setup' ? (
              <Setup onComplete={refresh} />
            ) : (
              <Navigate replace to="/setup" />
            )
          ) : emailVerification ? (
            <VerifyEmail key={user?.id || session.stage} {...appearance} />
          ) : enroll &&
            !recovery &&
            path !== '/register' &&
            (path !== '/account' || !new URLSearchParams(location.search).has('returnTo')) ? (
            <Navigate
              replace
              to={
                '/account?' +
                new URLSearchParams({
                  returnTo: authReturnPath(
                    new URLSearchParams(location.search).get('returnTo') ?? guestPath,
                  ),
                })
              }
            />
          ) : session.stage === 'challenge' && !recovery && path !== '/login' ? (
            <Navigate replace to={authPath('login', guestPath)} />
          ) : path === '/setup' ? (
            <Navigate replace to={user ? '/library' : '/'} />
          ) : path === '/' && user ? (
            <Navigate replace to="/library" />
          ) : recovery ? (
            <Recover
              key={location.key + ':' + (session.anonymous_id ?? session.csrf)}
              takeHandoff={takeRecoveryHandoff}
              {...appearance}
            />
          ) : authRoute && !emailOnboarding ? (
            <AuthPage key={location.key} {...appearance} />
          ) : enroll || (user && path === '/account' && continuingEnrollment) ? (
            <AuthFrame key={session.username ?? user?.username} {...appearance}>
              <Account enrollment />
            </AuthFrame>
          ) : emailOnboarding && onboardingReturn ? (
            <Navigate replace to={authReturnPath(onboardingReturn)} />
          ) : emailOnboarding ? (
            <EmailOnboarding key={user?.id} {...appearance} />
          ) : privateGate ? (
            <Navigate
              replace
              to={authPath('login', guestPath)}
              state={{ authFrom: config.public_access ? '/' : guestPath }}
            />
          ) : publicSurface ? (
            <PublicShell {...appearance}>
              <Landing />
            </PublicShell>
          ) : location.pathname.startsWith('/watch/') ? (
            <div className="viewer-shell" key={viewerIdentity}>
              <main id="main" className="viewer-page">
                <Routes>
                  <Route path="/watch/:id" element={<Viewer {...appearance} />} />
                </Routes>
              </main>
            </div>
          ) : (
            <WorkspaceShell key={user?.id} {...appearance}>
              <Routes>
                <Route
                  path="/library"
                  element={<Library key={libraryContext} activity={activity} />}
                />
                <Route path="/account" element={<Account />} />
                <Route path="/account/sessions" element={<Account section="sessions" />} />
                <Route path="/account/connections" element={<Account section="connections" />} />
                <Route path={adminRoute.path} element={<Admin key={user?.id} />} />
                <Route
                  path="*"
                  element={
                    <div className="inline-state">
                      <h1>{t('Page not found')}</h1>
                      <Link className="button" to="/library">
                        {t('Back to library')}
                      </Link>
                    </div>
                  }
                />
              </Routes>
            </WorkspaceShell>
          )}
          {toast && (
            <div className={'toast' + (!publicSurface ? ' member-toast' : '')} role="status">
              <span>{t(toast)}</span>
              <button
                className="icon-button"
                aria-label={t('Dismiss notification')}
                onClick={() => setToast('')}
              >
                <X size={16} />
              </button>
            </div>
          )}
        </StepUpProvider>
      </ConfirmationProvider>
    </AppContext.Provider>
  );
  return (
    <>
      {concealed && unavailable}
      <div style={{ display: concealed ? 'none' : 'contents' }} inert={concealed || undefined}>
        <WorkspaceConcealed.Provider value={concealed}>{workspaceView}</WorkspaceConcealed.Provider>
      </div>
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Boundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </Boundary>
  </StrictMode>,
);
