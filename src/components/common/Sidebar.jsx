import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Layout, Menu, ConfigProvider } from 'antd';
import { useAuth } from '../../contexts/AuthContext';
import { useSidebar } from '../../contexts/SidebarContext';
import { useNavigationItems } from '../../hooks/useNavigationItems';
import {NAVIGATION_SECTIONS,activeNavigationItem} from '../../navigation/navigationRegistry.mjs';
import {ChevronLeft,ChevronRight,LogOut} from '../../icons/fluent';
import { RetailOpsWordmark, RetailOpsMark } from './BrandLogo';
import './Sidebar.css';

const { Sider } = Layout;

const Sidebar = () => {
    const { user, logout } = useAuth();
    const { collapsed, toggle, isMobile, isOpen, closeMobile } = useSidebar();
    const navigate = useNavigate();
    const location = useLocation();
    
    // Local hover state for auto expand/collapsed logic — disabled on mobile drawer
    const [isHovered, setIsHovered] = useState(false);
    
    // On mobile the drawer is always fully expanded when open; collapsed only applies to desktop
    const visuallyCollapsed = !isMobile && collapsed && !isHovered;

    const navItems=useNavigationItems();
    const sections=NAVIGATION_SECTIONS.map(section=>({...section,items:navItems[section.id]||[]}));
    const handleNavigate=to=>{
        navigate(to);
        if(isMobile&&isOpen)closeMobile();
    };

    const initials = (
        (user?.firstName?.[0] || '') + (user?.lastName?.[0] || user?.firstName?.[1] || '')
    ).toUpperCase() || (user?.email?.[0] || 'U').toUpperCase();

    const menuItems=sections.filter(section=>section.items.length>0).map(section=>({
        key:section.id,type:'group',label:visuallyCollapsed?null:section.label,
        children:section.items.map(item=>({
            key:item.path,icon:React.createElement(item.icon,{size:16}),
            title:item.label,label:<span className="menu-label-text">{item.label}</span>,
        })),
    }));
    const activeItem=activeNavigationItem(navItems.all,location.pathname);
    const selectedKeys=activeItem?[activeItem.path]:[];

    return (
        <>
            {isMobile && isOpen && (
                <div
                    className="sidebar-mobile-backdrop"
                    onClick={closeMobile}
                    aria-hidden="true"
                />
            )}
            <ConfigProvider
                theme={{
                    components: {
                        Menu: {
                            itemSelectedColor: '#1565C0',
                            itemSelectedBg: '#E3F2FD',
                            itemHoverBg: '#F1F5F9',
                            itemHoverColor: '#0F172A',
                            groupTitleColor: '#94A3B8',
                            groupTitleFontSize: 9.5,
                            itemHeight: 34,
                            iconSize: 16,
                            itemPaddingInline: 12,
                        },
                    },
                }}
            >
                <Sider
                id="sidebar"
                width={240}
                collapsedWidth={70}
                collapsed={visuallyCollapsed}
                onMouseEnter={() => !isMobile && setIsHovered(true)}
                onMouseLeave={() => !isMobile && setIsHovered(false)}
                className={`sidebar-sider ${isMobile && !isOpen ? 'mobile-hidden' : ''}`}
                aria-label="Main navigation"
                style={{
                    height: '100vh',
                    position: 'relative',
                    zIndex: 100,
                    backgroundColor: 'var(--bg-sidebar)',
                    borderRight: '1px solid var(--border)',
                }}
            >
                {/* Logo Area */}
                <div className="logo-area">
                    {visuallyCollapsed ? (
                        <RetailOpsMark size={28} />
                    ) : (
                        <RetailOpsWordmark size={28} />
                    )}
                    <button className="sidebar-toggle" onClick={toggle} type="button" title={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed}>
                        <ChevronLeft size={12} style={{ transform: collapsed ? 'rotate(180deg)' : 'none' }} />
                    </button>
                </div>

                {/* Nav Body - Scrollable Menu Container */}
                <div className="nav-body custom-scrollbar">
                    <Menu
                        mode="inline"
                        selectedKeys={selectedKeys}
                        items={menuItems}
                        onClick={(info) => handleNavigate(info.key)}
                        style={{ borderRight: 0, background: 'transparent' }}
                        inlineIndent={14}
                    />
                </div>

                {/* Bottom Area */}
                <div className="bottom-area">
                    <button type="button" className="user-row" aria-label="Open your profile" onClick={() => handleNavigate('/profile')}>
                        <span className="user-avatar">
                            {initials}
                        </span>
                        {!visuallyCollapsed && (
                            <>
                                <span className="user-info">
                                    <span className="user-name">{user?.fullName || 'User'}</span>
                                    <span className="user-role">{user?.role?.displayName || user?.role?.name || 'User'}</span>
                                </span>
                                <ChevronRight size={14} className="user-arrow" />
                            </>
                        )}
                    </button>
                    <button
                        type="button"
                        className="logout-btn"
                        onClick={logout}
                        title="Logout" aria-label="Logout"
                    >
                        <LogOut size={16} />
                        {!visuallyCollapsed && <span>Logout</span>}
                    </button>
                </div>
            </Sider>
        </ConfigProvider>
        </>
    );
};

export default Sidebar;
