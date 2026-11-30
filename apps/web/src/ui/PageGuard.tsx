import { Component, type ReactNode } from 'react';
import { isNotLoaded, loadLiveVersion } from '../lib/freshness';
import i18n from '../lib/i18n';
import { reportCrash } from '../lib/watch';

/**
 * A page that crashes while drawing: instead of a blank screen, a short message and « Réessayer »; the error goes to
 * the Doctor (lib/watch). Another page (`page` changes) starts clean.
 * A page whose file could not be loaded (an old version's file gone after an update, or no connection): the live version
 * at once, once (lib/freshness); if that was just tried, « Réessayer » loads the whole page again — React keeps a page
 * that failed to load as failed, so drawing it again alone would only show the same message.
 */
export class PageGuard extends Component<{ page: string; children: ReactNode }, { failed: boolean; notLoaded: boolean }> {
  state = { failed: false, notLoaded: false };
  static getDerivedStateFromError(e: unknown) {
    return { failed: true, notLoaded: isNotLoaded(e) };
  }
  componentDidCatch(e: unknown) {
    reportCrash(e);
    if (isNotLoaded(e)) loadLiveVersion();
  }
  componentDidUpdate(prev: { page: string }) {
    if (prev.page !== this.props.page && this.state.failed) this.setState({ failed: false, notLoaded: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    const { notLoaded } = this.state;
    return (
      <div className="card" role="alert" style={{ margin: 16 }}>
        <p>{i18n.t(notLoaded ? 'common.pageNotLoaded' : 'common.pageCrashed')}</p>
        <button className="btn" onClick={() => (notLoaded ? location.reload() : this.setState({ failed: false, notLoaded: false }))}>
          {i18n.t('common.retry')}
        </button>
      </div>
    );
  }
}
