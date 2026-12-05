// Effective permissions are the verified server profile, not the user's role label.
export function hasEffectivePermission(user,permission){
 return typeof permission==='string'&&permission.length>0&&Array.isArray(user?.permissions)&&(user.permissions.includes(permission)||user.permissions.includes('*'));
}

export function hasAnyEffectivePermission(user,permissions){
 return Array.isArray(permissions)&&permissions.some(permission=>hasEffectivePermission(user,permission));
}
