import React, { ErrorInfo, ReactNode } from 'react';

interface Props {
    children: ReactNode;
    pageRecovery?: ReactNode;
}

interface State {
    hasError: boolean;
}

class ErrorBoundary extends React.Component<Props, State> {
    override state: State = {
        hasError: false,
    };

    static getDerivedStateFromError(): State {
        return { hasError: true };
    }

    componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        if (import.meta.env.DEV) console.error('Error caught by boundary:', error, errorInfo);
    }

    render() {
        if (this.state.hasError) {
            const { pageRecovery } = this.props;
            return (
                <div className={pageRecovery ? 'p-6 sm:p-8' : 'min-h-screen bg-slate-900 text-white p-8'}>
                    <div className="max-w-4xl mx-auto">
                        <h1 className="text-3xl font-bold text-red-500 mb-4">Something went wrong</h1>
                        <p>{pageRecovery ? "This page couldn't open." : 'Reload to try opening the app again.'}</p>
                        {pageRecovery ?? (
                            <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="mt-6 px-6 py-3 bg-purple-600 hover:bg-purple-700 rounded-lg font-semibold"
                            >
                                Reload Page
                            </button>
                        )}
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}

export default ErrorBoundary;
