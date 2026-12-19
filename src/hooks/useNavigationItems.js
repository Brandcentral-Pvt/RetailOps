import {useMemo} from 'react';
import {useAuth} from '../contexts/AuthContext';
import {visibleNavigation} from '../navigation/navigationRegistry.mjs';
import {LayoutDashboard, Store, ListTodo, Package, BarChart3, Search, TrendingUp, Activity, ScanSearch, Zap, Clock, RefreshCcw, PieChart, Warehouse, Target, Calendar, Users, Map, KeyRound, Database, FolderOpen, Settings, Webhook, DollarSign} from '../icons/fluent';

const icons=Object.freeze({LayoutDashboard, Store, ListTodo, Package, BarChart3, Search, TrendingUp, Activity, ScanSearch, Zap, Clock, RefreshCcw, PieChart, Warehouse, Target, Calendar, Users, Map, KeyRound, Database, FolderOpen, Settings, Webhook, DollarSign});

export function useNavigationItems(){
 const {user,loading,loadingPermissions}=useAuth();
 return useMemo(()=>{
  const groups=visibleNavigation(loading||loadingPermissions?null:user);
  return Object.fromEntries(Object.entries(groups).map(([key,items])=>[key,items.map(item=>({...item,icon:icons[item.icon]}))]));
 },[user,loading,loadingPermissions]);
}
