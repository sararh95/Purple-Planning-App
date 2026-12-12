import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useSettings } from '../hooks/useSettings';
import { Menu, X, Sun, Moon } from 'lucide-react';
import { StreakCounter } from './gamification/StreakCounter';

interface SidebarProps {
  activePath?: string;
}

const Sidebar: React.FC<SidebarProps> = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const activePath = location.pathname;
  const { user, logout } = useAuth();
  const { settings, updateSettings } = useSettings();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // ─────────────────────────────────────────────────────────────
  // Menu Configuration
  // ─────────────────────────────────────────────────────────────

  const mainMenuItems = [
    { path: '/dashboard', label: 'Dashboard', icon: 'monitoring' },
    { path: '/income', label: 'Income', icon: 'payments' },
    { path: '/expenses', label: 'Expenses', icon: 'credit_card' },
    { path: '/planning', label: 'Planning', icon: 'map' },
    { path: '/import', label: 'Import Statement', icon: 'upload_file' },
  ];

  const toolsMenuItems = [
    { path: '/ai-hub', label: 'AI Hub', icon: 'auto_awesome' },
    { path: '/budget', label: 'Budget', icon: 'pie_chart' },
    { path: '/goals', label: 'Goals', icon: 'flag' },
    { path: '/debt', label: 'Debt Manager', icon: 'trending_down' },
    { path: '/sinking-funds', label: 'Sinking Funds', icon: 'savings' },
    { path: '/micro-savings', label: 'Micro Savings', icon: 'account_balance_wallet' },
    { path: '/subscriptions', label: 'Subscriptions', icon: 'subscriptions' },
  ];

  // ─────────────────────────────────────────────────────────────
  // Handlers
  // ─────────────────────────────────────────────────────────────

  const toggleTheme = async () => {
    const newTheme = settings.theme === 'dark' ? 'light' : 'dark';
    // updateSettings applies the theme immediately and reverts it if the write
    // fails, so there is nothing to report here beyond its own toast.
    await updateSettings({ theme: newTheme });
  };

  const handleLogout = async () => {
    if (window.confirm("Are you sure you want to logout?")) {
      await logout();
      void navigate('/');
    }
  };

  const closeMobileMenu = () => setIsMobileMenuOpen(false);

  // ─────────────────────────────────────────────────────────────
  // Reusable Components
  // ─────────────────────────────────────────────────────────────

  // BL-O96: this used to destructure `key` out of props and declare it in the
  // type. React consumes `key` itself and never passes it through, and React 19
  // treats reading `props.key` as an error — so every render logged two console
  // errors. They were the only console errors in a full QA sweep, and noise like
  // that hides the real ones.
  const NavLink = ({ item, onClick }: { item: typeof mainMenuItems[0], onClick?: () => void }) => {
    const isActive = activePath === item.path;
    return (
      <Link
        to={item.path}
        onClick={onClick}
        className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg transition-all duration-200 group relative overflow-hidden ${isActive
          ? 'bg-primary text-white shadow-lg shadow-purple-500/30'
          : 'text-text-muted hover:bg-surface-highlight hover:text-[var(--color-text-main)]'
          }`}
      >
        <span className={`material-symbols-outlined text-[20px] ${isActive ? 'text-white' : 'text-text-muted group-hover:text-primary transition-colors'}`}>
          {item.icon}
        </span>
        <p className="text-[13px] font-medium leading-normal relative z-10">{item.label}</p>
        {isActive && <div className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-6 bg-white/20 rounded-r-full"></div>}
      </Link>
    );
  };

  const SectionHeader = ({ title }: { title: string }) => (
    <div className="mt-3 mb-1 px-2.5">
      <p className="text-[9px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">{title}</p>
    </div>
  );

  const ThemeToggle = () => (
    <button
      onClick={toggleTheme}
      className="flex items-center justify-between w-full px-2.5 py-2 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] hover:border-primary/30 transition-all duration-200 group cursor-pointer"
    >
      <div className="flex items-center gap-2">
        {settings.theme === 'dark' ? (
          <Sun size={16} className="text-amber-400" />
        ) : (
          <Moon size={16} className="text-indigo-500" />
        )}
        <span className="text-[13px] font-medium text-[var(--color-text-main)]">
          {settings.theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
        </span>
      </div>
      {/* Toggle Switch Visual */}
      <div className={`w-9 h-[18px] rounded-full relative transition-colors duration-300 ${settings.theme === 'dark' ? 'bg-indigo-500' : 'bg-amber-400'}`}>
        <div className={`absolute top-0.5 w-3.5 h-3.5 bg-white rounded-full shadow-md transition-transform duration-300 ${settings.theme === 'dark' ? 'left-0.5' : 'left-[18px]'}`}></div>
      </div>
    </button>
  );

  const UserCard = () => (
    <div className="flex items-center gap-2 mt-2 px-2 py-2 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)]">
      <div
        className="size-7 flex items-center justify-center bg-primary text-white text-xs font-bold rounded-full bg-center bg-cover border-2 border-primary/20 shrink-0"
        style={{
          backgroundImage: user?.photoURL ? `url("${user.photoURL}")` : undefined
        }}
      >{!user?.photoURL && (user?.displayName || user?.email?.split('@')[0] || 'User')
          .trim().split(/\s+/).map(part => Array.from(part)[0]).slice(0, 2).join('').toUpperCase()}</div>
      <div className="flex flex-col overflow-hidden flex-1 min-w-0">
        <p className="text-[var(--color-text-main)] text-xs font-bold truncate">
          {user?.displayName || user?.email?.split('@')[0] || 'User'}
        </p>
        <p className="text-text-muted text-[10px] truncate">Free Plan</p>
      </div>
    </div>
  );

  const FooterActions = ({ onCloseMobile }: { onCloseMobile?: () => void }) => (
    <div className="mt-auto pt-2 border-t border-[var(--color-surface-border)] space-y-1">
      {/* Theme Toggle */}
      <ThemeToggle />

      {/* Settings Link */}
      <Link
        to="/settings"
        onClick={onCloseMobile}
        className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg transition-all duration-200 group ${activePath === '/settings'
          ? 'bg-primary text-white shadow-lg shadow-purple-500/30'
          : 'text-text-muted hover:bg-surface-highlight hover:text-[var(--color-text-main)]'
          }`}
      >
        <span className={`material-symbols-outlined text-[20px] ${activePath === '/settings' ? 'text-white' : 'group-hover:text-primary'} transition-colors`}>
          settings
        </span>
        <p className="text-[13px] font-medium leading-normal">Settings</p>
      </Link>

      {/* Logout Button */}
      <button
        onClick={handleLogout}
        className="flex items-center gap-2.5 px-2.5 py-1.5 w-full rounded-lg text-text-muted hover:bg-red-500/10 hover:text-red-500 transition-colors group cursor-pointer"
      >
        <span className="material-symbols-outlined text-[20px] group-hover:text-red-500 transition-colors">logout</span>
        <p className="text-[13px] font-medium leading-normal">Logout</p>
      </button>

      {/* User Profile Card */}
      <UserCard />
    </div>
  );

  // ─────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────

  return (
    <>
      {/* ═══════════════════════════════════════════════════════════ */}
      {/* Mobile Header */}
      {/* ═══════════════════════════════════════════════════════════ */}
      <div className="lg:hidden fixed top-0 left-0 right-0 z-[100] bg-[var(--color-sidebar-bg)] border-b border-[var(--color-sidebar-border)] px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Link to="/" className="flex items-center justify-center size-9 rounded-xl bg-gradient-to-br from-primary to-primary-dark text-white shadow-lg shadow-primary/25">
            <span className="material-symbols-outlined text-[20px]">savings</span>
          </Link>
          <div>
            <h1 className="text-[var(--color-text-main)] text-sm font-bold">Purple Planning</h1>
          </div>
        </div>
        <button
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          className="p-2 rounded-lg hover:bg-surface-highlight transition-colors"
          aria-label="Toggle menu"
        >
          {isMobileMenuOpen ? (
            <X className="w-6 h-6 text-[var(--color-text-main)]" />
          ) : (
            <Menu className="w-6 h-6 text-[var(--color-text-main)]" />
          )}
        </button>
      </div>

      {/* Mobile Menu Overlay */}
      {isMobileMenuOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/50 z-40 backdrop-blur-sm"
          onClick={closeMobileMenu}
        />
      )}

      {/* ═══════════════════════════════════════════════════════════ */}
      {/* Mobile Sidebar Drawer */}
      {/* ═══════════════════════════════════════════════════════════ */}
      <aside
        className={`lg:hidden fixed top-0 left-0 bottom-0 w-72 z-[60] bg-[var(--color-sidebar-bg)] border-r border-[var(--color-sidebar-border)] transform transition-transform duration-300 ease-in-out ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
      >
        <div className="flex flex-col h-full p-4">
          {/* Header */}
          <div className="flex gap-2.5 items-center mb-4 px-2 mt-1">
            <Link to="/" onClick={closeMobileMenu} className="flex items-center justify-center size-9 rounded-xl bg-gradient-to-br from-primary to-primary-dark text-white shadow-lg shadow-primary/25">
              <span className="material-symbols-outlined text-[22px]">savings</span>
            </Link>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <h1 className="text-[var(--color-text-main)] text-sm font-bold leading-normal tracking-tight">Purple Planning</h1>
                <StreakCounter />
              </div>
              <p className="text-text-muted text-[10px] font-normal leading-normal">Financial Freedom</p>
            </div>
          </div>

          {/* Navigation */}
          <nav className="flex flex-col gap-1.5 flex-1 overflow-y-auto no-scrollbar">
            {/* Main Menu */}
            {mainMenuItems.map((item) => (
              <NavLink key={item.path} item={item} onClick={closeMobileMenu} />
            ))}

            {/* Tools Section */}
            <SectionHeader title="AI Tools" />
            {toolsMenuItems.map((item) => (
              <NavLink key={item.path} item={item} onClick={closeMobileMenu} />
            ))}
          </nav>

          {/* Footer */}
          <FooterActions onCloseMobile={closeMobileMenu} />
        </div>
      </aside>

      {/* ═══════════════════════════════════════════════════════════ */}
      {/* Desktop Sidebar */}
      {/* ═══════════════════════════════════════════════════════════ */}
      <aside className="hidden lg:flex w-64 flex-col border-r border-surface-border bg-[var(--color-sidebar-bg)] border-[var(--color-sidebar-border)] flex-shrink-0 h-screen sticky top-0 transition-colors duration-300">
        <div className="flex flex-col h-full p-4">
          {/* Header */}
          <div className="flex gap-2.5 items-center mb-4 px-2 mt-1">
            <Link to="/" className="flex items-center justify-center size-9 rounded-xl bg-gradient-to-br from-primary to-primary-dark text-white shadow-lg shadow-primary/25">
              <span className="material-symbols-outlined text-[22px]">savings</span>
            </Link>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <h1 className="text-[var(--color-text-main)] text-sm font-bold leading-normal tracking-tight">Purple Planning</h1>
                <StreakCounter />
              </div>
              <p className="text-text-muted text-[10px] font-normal leading-normal">Financial Freedom</p>
            </div>
          </div>

          {/* Navigation */}
          <nav className="flex flex-col gap-1.5 flex-1 overflow-y-auto no-scrollbar">
            {/* Main Menu */}
            {mainMenuItems.map((item) => (
              <NavLink key={item.path} item={item} />
            ))}

            {/* Tools Section */}
            <SectionHeader title="AI Tools" />
            {toolsMenuItems.map((item) => (
              <NavLink key={item.path} item={item} />
            ))}
          </nav>

          {/* Footer */}
          <FooterActions />
        </div>
      </aside>
    </>
  );
};

export default Sidebar;