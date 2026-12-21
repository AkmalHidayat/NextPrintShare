import React, { useEffect, useRef, useState } from 'react';
import {
  Printer,
  Scan,
  Clock,
  Settings,
  Globe,
  Wifi,
  Sun,
  Moon,
  Smartphone,
  User as UserIcon,
  LogOut,
  KeyRound,
  AlertTriangle,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X
} from 'lucide-react';
import { Quota, TunnelStatus, UserProfile } from '../types';
import { useTheme } from '../context/ThemeContext';
import { useI18n } from '../context/I18nContext';

export type NavTab = 'print' | 'scan' | 'queue' | 'admin';

interface LayoutProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  user: UserProfile;
  quota: Quota | null;
  tunnel: TunnelStatus;
  sseConnected: boolean;
  activeQueueCount?: number;
  appVersion?: string;
  onGeneratePairing: () => void;
  onOpenChangePassword: () => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export function Layout({
  activeTab,
  onTabChange,
  user,
  quota,
  tunnel,
  sseConnected,
  activeQueueCount = 0,
  appVersion = '2.1.0',
  onGeneratePairing,
  onOpenChangePassword,
  onLogout,
  children
}: LayoutProps) {
  const { resolvedTheme, toggleTheme } = useTheme();
  const { lang, toggleLang, t } = useI18n();
  const [collapsed, setCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px) and (min-width: 769px)').matches
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const mobileMenuBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileDrawerOpen(false);
        mobileMenuBtnRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileDrawerOpen]);

  const quotaPct =
    quota && quota.periodType !== 'unlimited' && quota.maxPages > 0
      ? Math.min(100, Math.round((quota.usedPages / quota.maxPages) * 100))
      : 0;

  const workspaceItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'print', label: t('tabPrint'), icon: <Printer size={18} aria-hidden="true" /> },
    { id: 'scan', label: t('tabScan'), icon: <Scan size={18} aria-hidden="true" /> },
    { id: 'queue', label: t('tabQueue'), icon: <Clock size={18} aria-hidden="true" /> }
  ];

  const allNavItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    ...workspaceItems,
    ...(user.role === 'admin' ? [{ id: 'admin' as NavTab, label: t('tabAdmin'), icon: <Settings size={18} aria-hidden="true" /> }] : [])
  ];

  const activeLabel = allNavItems.find(item => item.id === activeTab)?.label || 'NextPrintShare';

  const handleSelectTab = (tab: NavTab) => {
    onTabChange(tab);
    setMobileDrawerOpen(false);
  };

  const renderSidebarBody = (isMobileDrawer: boolean) => {
    const hideLabels = !isMobileDrawer && collapsed;
    return (
      <>
        <div className="sidebar-top">
          <div className="sidebar-brand-row">
            <div className="brand-wrap">
              <div className="brand-icon" aria-hidden="true">
                <Printer size={19} />
              </div>
              {!hideLabels && (
                <div className="sidebar-hide-collapsed" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '1rem', fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.15 }}>
                    NextPrintShare
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>v{appVersion}</div>
                </div>
              )}
            </div>

            {isMobileDrawer ? (
              <button
                type="button"
                onClick={() => {
                  setMobileDrawerOpen(false);
                  mobileMenuBtnRef.current?.focus();
                }}
                className="icon-btn"
                aria-label={t('closeMenu')}
              >
                <X size={17} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setCollapsed(c => !c)}
                className="icon-btn"
                style={{ width: 34, height: 34 }}
                aria-expanded={!collapsed}
                aria-label={collapsed ? t('expandSidebar') : t('collapseSidebar')}
                title={collapsed ? t('expandSidebar') : t('collapseSidebar')}
              >
                {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
              </button>
            )}
          </div>

          <nav aria-label={isMobileDrawer ? 'Menu seluler' : 'Navigasi utama'}>
            <div className="nav-group">
              {!hideLabels && <div className="nav-group-label sidebar-hide-collapsed">{t('navWorkspace')}</div>}
              {workspaceItems.map(item => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectTab(item.id)}
                  className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
                  aria-current={activeTab === item.id ? 'page' : undefined}
                  aria-label={item.label}
                  title={item.label}
                >
                  {item.icon}
                  {!hideLabels && (
                    <span className="sidebar-hide-collapsed" style={{ flex: 1 }}>
                      {item.label}
                    </span>
                  )}
                  {!hideLabels && item.id === 'queue' && activeQueueCount > 0 && (
                    <span className="badge badge-primary mono sidebar-hide-collapsed" style={{ fontSize: '0.68rem', padding: '0.1rem 0.42rem' }}>
                      {activeQueueCount}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {user.role === 'admin' && (
              <div className="nav-group" style={{ marginTop: '0.9rem' }}>
                {!hideLabels && <div className="nav-group-label sidebar-hide-collapsed">{t('navSystem')}</div>}
                <button
                  type="button"
                  onClick={() => handleSelectTab('admin')}
                  className={`nav-item ${activeTab === 'admin' ? 'active' : ''}`}
                  aria-current={activeTab === 'admin' ? 'page' : undefined}
                  aria-label={t('tabAdmin')}
                  title={t('tabAdmin')}
                >
                  <Settings size={18} aria-hidden="true" />
                  {!hideLabels && <span className="sidebar-hide-collapsed">{t('tabAdmin')}</span>}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileDrawerOpen(false);
                    onGeneratePairing();
                  }}
                  className="nav-item"
                  aria-label={t('pairDevice')}
                  title={t('pairDevice')}
                >
                  <Smartphone size={18} aria-hidden="true" />
                  {!hideLabels && <span className="sidebar-hide-collapsed">{t('pairDevice')}</span>}
                </button>
              </div>
            )}
          </nav>
        </div>

        <div className="sidebar-footer">
          {!hideLabels && (
            <div className="sidebar-hide-collapsed" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
              <span className={`badge ${tunnel.enabled ? 'badge-success' : 'badge-neutral'}`}>
                {tunnel.enabled ? <Globe size={12} aria-hidden="true" /> : <Wifi size={12} aria-hidden="true" />}
                {tunnel.enabled ? t('statusOnline') : t('statusLocal')}
              </span>
              {sseConnected && (
                <span className="badge badge-success">
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'currentColor' }} aria-hidden="true" />
                  {t('liveConnected')}
                </span>
              )}
            </div>
          )}

          <div
            className="card-subtle"
            style={{
              padding: hideLabels ? '0.45rem' : '0.7rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.45rem'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: hideLabels ? 'center' : 'space-between', gap: '0.4rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
                <UserIcon size={16} color="var(--primary)" aria-hidden="true" />
                {!hideLabels && (
                  <div className="sidebar-hide-collapsed" style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '0.82rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {user.displayName}
                    </div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>{user.role.toUpperCase()}</div>
                  </div>
                )}
              </div>
            </div>

            {!hideLabels && quota && (
              <div className="sidebar-hide-collapsed" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                  <span>{t('quota')}</span>
                  <strong className="mono">
                    {quota.periodType === 'unlimited' ? 'Unlimited' : `${quota.usedPages}/${quota.maxPages}`}
                  </strong>
                </div>
                {quota.periodType !== 'unlimited' && (
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${quotaPct}%`,
                        background: quotaPct >= 90 ? 'var(--danger)' : quotaPct >= 70 ? 'var(--warning)' : 'var(--primary)'
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: '0.35rem', justifyContent: hideLabels ? 'center' : 'flex-start', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => {
                  setMobileDrawerOpen(false);
                  onOpenChangePassword();
                }}
                className="btn btn-outline btn-sm"
                style={{ flex: hideLabels ? '0 0 auto' : 1, padding: '0.3rem 0.5rem' }}
                aria-label={t('changePassword')}
                title={t('changePassword')}
              >
                <KeyRound size={14} aria-hidden="true" />
                {!hideLabels && <span className="sidebar-hide-collapsed">{t('shortPassword')}</span>}
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="btn btn-danger btn-sm"
                style={{ flex: hideLabels ? '0 0 auto' : 1, padding: '0.3rem 0.5rem' }}
                aria-label={t('logout')}
                title={t('logout')}
              >
                <LogOut size={14} aria-hidden="true" />
                {!hideLabels && <span className="sidebar-hide-collapsed">{t('logout')}</span>}
              </button>
            </div>
          </div>
        </div>
      </>
    );
  };

  return (
    <div className={`shell-frame ${collapsed ? 'collapsed' : 'expanded-tablet'}`}>
      <aside className="sidebar-rail">{renderSidebarBody(false)}</aside>

      <div className="shell-main-col">
        <header className="workspace-topbar">
          <div className="topbar-left">
            <button
              ref={mobileMenuBtnRef}
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className="btn btn-outline btn-sm mobile-menu-trigger"
              aria-expanded={mobileDrawerOpen}
              aria-label={t('openNavMenu')}
            >
              <Menu size={16} aria-hidden="true" /> {t('menuLabel')}
            </button>
            <h1 className="topbar-title">{activeLabel}</h1>
          </div>

          <div className="header-actions">
            <span className={`badge topbar-status-badge ${tunnel.enabled ? 'badge-success' : 'badge-neutral'}`}>
              {tunnel.enabled ? <Globe size={13} aria-hidden="true" /> : <Wifi size={13} aria-hidden="true" />}
              {tunnel.enabled ? t('statusOnline') : t('statusLocal')}
            </span>

            <button
              type="button"
              onClick={toggleLang}
              className="icon-btn"
              title="Ganti Bahasa (ID / EN)"
              aria-label="Ganti Bahasa"
            >
              <span className="mono" style={{ fontSize: '0.72rem', fontWeight: 700 }}>{lang.toUpperCase()}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="icon-btn"
              title="Ganti Tema (Terang / Gelap)"
              aria-label="Ganti Tema"
            >
              {resolvedTheme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
            </button>
          </div>
        </header>

        <div className="shell-content">
          {user.mustChangePassword && (
            <div className="alert-banner">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <AlertTriangle size={18} aria-hidden="true" />
                <span>{t('defaultPwdWarning')}</span>
              </div>
              <button type="button" onClick={onOpenChangePassword} className="btn btn-primary btn-sm">
                <KeyRound size={14} aria-hidden="true" /> {t('changePassword')}
              </button>
            </div>
          )}

          <main>{children}</main>
        </div>
      </div>

      {mobileDrawerOpen && (
        <div
          className="mobile-drawer-backdrop"
          onClick={() => {
            setMobileDrawerOpen(false);
            mobileMenuBtnRef.current?.focus();
          }}
        >
          <aside className="mobile-drawer" onClick={e => e.stopPropagation()} aria-label="Menu navigasi mobile">
            {renderSidebarBody(true)}
          </aside>
        </div>
      )}

      <nav className="bottom-nav" aria-label="Navigasi cepat mobile">
        {allNavItems.map(item => (
          <button
            key={item.id}
            type="button"
            onClick={() => handleSelectTab(item.id)}
            className={`bottom-nav-btn ${activeTab === item.id ? 'active' : ''}`}
            aria-current={activeTab === item.id ? 'page' : undefined}
          >
            {item.icon}
            <span>
              {item.label}
              {item.id === 'queue' && activeQueueCount > 0 ? ` (${activeQueueCount})` : ''}
            </span>
          </button>
        ))}
      </nav>
    </div>
  );
}
