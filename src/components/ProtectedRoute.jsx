import React from 'react';
import { Navigate } from 'react-router-dom';
import { Alert, Button } from 'antd';
import { useAuth } from '../contexts/AuthContext';
import Spinner from './Spinner';
import {canAccessRoute} from '../navigation/navigationRegistry.mjs';
import {hasAnyEffectivePermission} from '../navigation/effectivePermissions.mjs';

const ProtectedRoute = ({ children, permission, requiredRole, routePath }) => {
    const {
        isAuthenticated,
        sessionError,
        retrySession,
        loading,             // general auth loading (user still being fetched)
        loadingPermissions,  // true while permissions are loaded after login
        user,
    } = useAuth();

    // Still verifying the user’s session OR loading permissions
    if (loading || loadingPermissions) {
        return <Spinner fullPage tip="Verifying access..." />;
    }

    if (!isAuthenticated && sessionError) {
        return <main style={{minHeight:'100vh',display:'grid',placeItems:'center',padding:24}}>
            <div style={{width:'100%',maxWidth:460}}>
                <Alert showIcon type="warning" message="Session verification unavailable" description={sessionError}
                    action={<Button onClick={retrySession}>Retry</Button>}/>
            </div>
        </main>;
    }
    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }

    // Route policies and navigation use the same explicit grants. A role label
    // or seller scope is never a substitute for a permission.
    if (requiredRole && user?.role?.name !== requiredRole) return <Navigate to="/unauthorized" replace />;
    if (routePath && !canAccessRoute(user,routePath)) return <Navigate to="/unauthorized" replace />;
    if (permission && !hasAnyEffectivePermission(user,Array.isArray(permission)?permission:[permission])) return <Navigate to="/unauthorized" replace />;

    return children;
};

export default ProtectedRoute;