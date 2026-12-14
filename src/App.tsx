import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { useAuth } from './hooks/useAuth';
import { ToastProvider } from './contexts/ToastContext';
import { AuthLoadingOverlay } from './components/AuthLoadingOverlay';
import type { CustomerProfile, UserRole, WorkerProfile } from './types';

import { LandingPage } from './pages/LandingPage';
import { AuthPage } from './pages/AuthPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { VerifyMobilePage } from './pages/VerifyMobilePage';
import { AdminLoginPage } from './pages/admin/AdminLoginPage';

import { CustomerLayout } from './pages/customer/CustomerLayout';
import { CustomerHomePage } from './pages/customer/CustomerHomePage';
import { ServiceRequestPage } from './pages/customer/ServiceRequestPage';
import { CustomerBookingsPage } from './pages/customer/CustomerBookingsPage';
import { CustomerBookingDetailPage } from './pages/customer/CustomerBookingDetailPage';
import { CustomerMessagesPage } from './pages/customer/CustomerMessagesPage';
import { CustomerAddressesPage } from './pages/customer/CustomerAddressesPage';
import { CustomerProfilePage } from './pages/customer/CustomerProfilePage';

import { WorkerLayout } from './pages/worker/WorkerLayout';
import { WorkerDashboardPage } from './pages/worker/WorkerDashboardPage';
import { WorkerJobDetailPage } from './pages/worker/WorkerJobDetailPage';
import { WorkerMessagesPage } from './pages/worker/WorkerMessagesPage';
import { WorkerEarningsPage } from './pages/worker/WorkerEarningsPage';
import { WorkerOnboardingPage } from './pages/worker/WorkerOnboardingPage';
import { WorkerProfilePage } from './pages/worker/WorkerProfilePage';

import { AdminLayout } from './pages/admin/AdminLayout';
import { AdminDashboardPage } from './pages/admin/AdminDashboardPage';

const RequireRole: React.FC<{ role: UserRole; children: React.ReactNode }> = ({
  role,
  children,
}) => {
  const { session, loading } = useAuth();
  if (loading) {
    return <AuthLoadingOverlay title="Loading Go Coolie..." />;
  }
  if (!session) {
    return <Navigate to={role === 'admin' ? '/admin/login' : `/login/${role}`} replace />;
  }
  if (session.role !== role) {
    if (session.role === 'worker') {
      const w = session.user as WorkerProfile;
      if (!w?.mobile_verified || !w?.phone) return <Navigate to="/verify-mobile" replace />;
      return <Navigate to="/worker/dashboard" replace />;
    }
    if (session.role === 'admin') return <Navigate to="/admin/dashboard" replace />;
    const c = session.user as CustomerProfile;
    if (!c?.mobile_verified || !c?.phone) return <Navigate to="/verify-mobile" replace />;
    return <Navigate to="/customer/home" replace />;
  }

  // Mandatory centralized Phone OTP verification gate for customers & workers
  if (role === 'customer' || role === 'worker') {
    const profile = session.user as CustomerProfile | WorkerProfile;
    if (!profile?.mobile_verified || !profile?.phone) {
      return <Navigate to="/verify-mobile" replace />;
    }
  }

  return <>{children}</>;
};

const RequireWorkerProfileSetup: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { session } = useAuth();
  const worker = session?.user as WorkerProfile | undefined;
  if (!worker?.full_name?.trim() || !worker?.city_area?.trim()) {
    return <Navigate to="/worker/onboarding" replace />;
  }
  return <>{children}</>;
};

export const App: React.FC = () => {
  return (
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<AuthPage />} />
            <Route path="/login/customer" element={<AuthPage fixedRole="customer" />} />
            <Route path="/login/worker" element={<AuthPage fixedRole="worker" />} />
            <Route path="/verify-mobile" element={<VerifyMobilePage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/admin/login" element={<AdminLoginPage />} />

            {/* Customer Portal */}
            <Route
              path="/customer"
              element={
                <RequireRole role="customer">
                  <CustomerLayout />
                </RequireRole>
              }
            >
              <Route index element={<Navigate to="/customer/home" replace />} />
              <Route path="home" element={<CustomerHomePage />} />
              <Route path="request" element={<ServiceRequestPage />} />
              <Route path="bookings" element={<CustomerBookingsPage />} />
              <Route path="bookings/:id" element={<CustomerBookingDetailPage />} />
              <Route path="messages" element={<CustomerMessagesPage />} />
              <Route path="addresses" element={<CustomerAddressesPage />} />
              <Route path="profile" element={<CustomerProfilePage />} />
            </Route>

            {/* Worker / Partner Portal */}
            <Route
              path="/worker"
              element={
                <RequireRole role="worker">
                  <WorkerLayout />
                </RequireRole>
              }
            >
              <Route index element={<Navigate to="/worker/dashboard" replace />} />
              <Route
                path="dashboard"
                element={
                  <RequireWorkerProfileSetup>
                    <WorkerDashboardPage />
                  </RequireWorkerProfileSetup>
                }
              />
              <Route
                path="jobs/:id"
                element={
                  <RequireWorkerProfileSetup>
                    <WorkerJobDetailPage />
                  </RequireWorkerProfileSetup>
                }
              />
              <Route
                path="messages"
                element={
                  <RequireWorkerProfileSetup>
                    <WorkerMessagesPage />
                  </RequireWorkerProfileSetup>
                }
              />
              <Route
                path="earnings"
                element={
                  <RequireWorkerProfileSetup>
                    <WorkerEarningsPage />
                  </RequireWorkerProfileSetup>
                }
              />
              <Route path="onboarding" element={<WorkerOnboardingPage />} />
              <Route path="profile" element={<WorkerProfilePage />} />
            </Route>

            {/* Protected Admin Portal */}
            <Route
              path="/admin"
              element={
                <RequireRole role="admin">
                  <AdminLayout />
                </RequireRole>
              }
            >
              <Route index element={<Navigate to="/admin/dashboard" replace />} />
              <Route path="dashboard" element={<AdminDashboardPage />} />
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
  );
};

export default App;
