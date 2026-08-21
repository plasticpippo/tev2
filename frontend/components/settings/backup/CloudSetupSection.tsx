import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backupService } from '../../../services/backupService';
import type { CloudStatus } from './useBackup';
import { Spinner } from './JobProgress';

// Section 2: MEGA cloud account setup — install the CLI tool, log in, log out.
// The install/login endpoints are asynchronous too, but the original UI did
// not surface their job output, so these polls stay lightweight (30 retries).
export const CloudSetupSection: React.FC<{
    cloudStatus: CloudStatus | null;
    cloudStatusLoading: boolean;
    onStatusRefresh: () => void;
}> = ({ cloudStatus, cloudStatusLoading, onStatusRefresh }) => {
    const { t } = useTranslation('admin');

    const [installingMega, setInstallingMega] = useState(false);
    const [loginForm, setLoginForm] = useState({ email: '', password: '' });
    const [loginLoading, setLoginLoading] = useState(false);
    const [logoutLoading, setLogoutLoading] = useState(false);
    const [setupError, setSetupError] = useState<string | null>(null);
    const [setupSuccess, setSetupSuccess] = useState<string | null>(null);

    const isMountedRef = useRef(true);

    useEffect(() => {
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    const pollSetupJob = (jobId: string, onSuccess: () => void, onFailure: () => void, retries = 0) => {
        if (retries >= 30 || !isMountedRef.current) return;

        backupService
            .getJobStatus(jobId)
            .then((job) => {
                if (!isMountedRef.current) return;
                if (job.status === 'success') {
                    onSuccess();
                } else if (job.status === 'failed') {
                    onFailure();
                } else {
                    setTimeout(() => pollSetupJob(jobId, onSuccess, onFailure, retries + 1), 2000);
                }
            })
            .catch(() => {
                if (!isMountedRef.current) return;
                setTimeout(() => pollSetupJob(jobId, onSuccess, onFailure, retries + 1), 2000);
            });
    };

    const handleInstallMega = async () => {
        setInstallingMega(true);
        setSetupError(null);
        setSetupSuccess(null);

        try {
            const data = await backupService.installMega();

            pollSetupJob(
                data.jobId,
                () => {
                    if (!isMountedRef.current) return;
                    setSetupSuccess(t('settings.backup.cloud.install.success'));
                    setInstallingMega(false);
                    onStatusRefresh();
                },
                () => {
                    if (!isMountedRef.current) return;
                    setSetupError(t('settings.backup.cloud.install.failed'));
                    setInstallingMega(false);
                }
            );
        } catch (err) {
            setSetupError(err instanceof Error && err.message ? err.message : t('settings.backup.cloud.install.failed'));
            setInstallingMega(false);
        }
    };

    const handleMegaLogin = async () => {
        if (!loginForm.email || !loginForm.password) {
            setSetupError(t('errors.backup.emailAndPasswordRequired'));
            return;
        }

        setLoginLoading(true);
        setSetupError(null);
        setSetupSuccess(null);

        try {
            const data = await backupService.megaLogin(loginForm.email, loginForm.password);

            pollSetupJob(
                data.jobId,
                () => {
                    if (!isMountedRef.current) return;
                    setSetupSuccess(t('settings.backup.cloud.login.success'));
                    onStatusRefresh();
                },
                () => {
                    if (!isMountedRef.current) return;
                    setSetupError(t('settings.backup.cloud.login.failed'));
                }
            );
        } catch (err) {
            setSetupError(err instanceof Error && err.message ? err.message : t('settings.backup.cloud.login.failed'));
        } finally {
            setLoginLoading(false);
        }
    };

    const handleMegaLogout = async () => {
        setLogoutLoading(true);
        setSetupError(null);
        setSetupSuccess(null);

        try {
            await backupService.megaLogout();
            setSetupSuccess(t('settings.backup.cloud.logout.success'));
            onStatusRefresh();
        } catch (err) {
            setSetupError(err instanceof Error && err.message ? err.message : t('settings.backup.cloud.errors.logoutFailed'));
        } finally {
            setLogoutLoading(false);
        }
    };

    const renderStatusIndicator = () => {
        if (cloudStatusLoading) {
            return <p className="text-slate-400">{t('settings.backup.cloud.status.loading')}</p>;
        }

        if (!cloudStatus?.installed) {
            return <p className="text-amber-400">{t('settings.backup.cloud.status.notInstalled')}</p>;
        }

        if (!cloudStatus.loggedIn) {
            return <p className="text-amber-400">{t('settings.backup.cloud.status.installedNotLoggedIn')}</p>;
        }

        return <p className="text-green-400">{t('settings.backup.cloud.status.loggedIn', { email: cloudStatus.email })}</p>;
    };

    return (
        <div className="bg-slate-800 p-4 rounded-md">
            <h4 className="text-lg font-semibold text-slate-300 mb-2">{t('settings.backup.cloud.setupTitle')}</h4>
            <p className="text-slate-400 mb-3">{t('settings.backup.cloud.setupDescription')}</p>

            {renderStatusIndicator()}

            {setupError && (
                <div className="bg-red-900/50 border border-red-600 text-red-200 px-4 py-3 rounded-md mt-3">
                    {setupError}
                </div>
            )}

            {setupSuccess && (
                <div className="bg-green-900/50 border border-green-600 text-green-200 px-4 py-3 rounded-md mt-3">
                    {setupSuccess}
                </div>
            )}

            {!cloudStatusLoading && !cloudStatus?.installed && (
                <div className="mt-4">
                    <p className="text-sm text-slate-400 mb-2">{t('settings.backup.cloud.install.description')}</p>
                    <button
                        onClick={handleInstallMega}
                        disabled={installingMega}
                        className="bg-amber-600 hover:bg-amber-500 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {installingMega ? (
                            <>
                                <Spinner />
                                {t('settings.backup.cloud.install.installing')}
                            </>
                        ) : (
                            t('settings.backup.cloud.install.button')
                        )}
                    </button>
                </div>
            )}

            {!cloudStatusLoading && cloudStatus?.installed && !cloudStatus.loggedIn && (
                <div className="mt-4 space-y-3">
                    <div>
                        <label className="block text-sm text-slate-300 mb-1">{t('settings.backup.cloud.login.email')}</label>
                        <input
                            type="email"
                            value={loginForm.email}
                            onChange={(e) => setLoginForm({ ...loginForm, email: e.target.value })}
                            placeholder={t('settings.backup.cloud.login.emailPlaceholder')}
                            className="w-full bg-slate-700 text-slate-200 px-3 py-2 rounded-md border border-slate-600 focus:border-amber-500 focus:outline-none"
                        />
                    </div>
                    <div>
                        <label className="block text-sm text-slate-300 mb-1">{t('settings.backup.cloud.login.password')}</label>
                        <input
                            type="password"
                            value={loginForm.password}
                            onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                            placeholder={t('settings.backup.cloud.login.passwordPlaceholder')}
                            className="w-full bg-slate-700 text-slate-200 px-3 py-2 rounded-md border border-slate-600 focus:border-amber-500 focus:outline-none"
                        />
                    </div>
                    <button
                        onClick={handleMegaLogin}
                        disabled={loginLoading}
                        className="w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-2 rounded-md transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {loginLoading ? (
                            <>
                                <Spinner />
                                {t('settings.backup.cloud.login.loggingIn')}
                            </>
                        ) : (
                            t('settings.backup.cloud.login.button')
                        )}
                    </button>
                </div>
            )}

            {!cloudStatusLoading && cloudStatus?.loggedIn && (
                <div className="mt-4 flex items-center justify-between">
                    <div>
                        <p className="text-sm text-slate-300">{t('settings.backup.cloud.usage.title')}</p>
                        <p className="text-sm text-slate-400">{cloudStatus.email}</p>
                    </div>
                    <button
                        onClick={handleMegaLogout}
                        disabled={logoutLoading}
                        className="bg-slate-600 hover:bg-slate-500 text-white font-bold py-2 px-4 rounded-md transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {logoutLoading ? (
                            <>
                                <Spinner />
                                {t('settings.backup.cloud.logout.loggingOut')}
                            </>
                        ) : (
                            t('settings.backup.cloud.logout.button')
                        )}
                    </button>
                </div>
            )}
        </div>
    );
};
