import React, { ErrorInfo, ReactNode } from 'react';
import { reportClientError } from '../utils/errorReporter';

interface Props {
    children: ReactNode;
}

interface State {
    hasError: boolean;
    error: Error | null;
    errorInfo: ErrorInfo | null;
}

class ErrorBoundary extends React.Component<Props, State> {
    // @ts-ignore - TypeScript config issue with useDefineForClassFields
    override state: State = {
        hasError: false,
        error: null,
        errorInfo: null
    };

    static getDerivedStateFromError(error: Error): State {
        return { hasError: true, error, errorInfo: null };
    }

    componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        reportClientError('boundary', error);
        if (import.meta.env.DEV) console.error('Error caught by boundary:', error, errorInfo);
        // @ts-ignore - TypeScript config issue with method resolution
        this.setState({
            error,
            errorInfo
        });
    }

    render() {
        if (this.state.hasError) {
            return (
                <div className="min-h-screen bg-slate-900 text-white p-8">
                    <div className="max-w-4xl mx-auto">
                        <h1 className="text-3xl font-bold text-red-500 mb-4">Something went wrong</h1>
                        <div className="bg-slate-800 rounded-lg p-6 mb-4">
                            <h2 className="text-xl font-semibold mb-2">Error:</h2>
                            <pre className="text-red-400 text-sm overflow-auto">
                                {this.state.error?.toString()}
                            </pre>
                        </div>
                        {this.state.errorInfo && (
                            <div className="bg-slate-800 rounded-lg p-6">
                                <h2 className="text-xl font-semibold mb-2">Stack Trace:</h2>
                                <pre className="text-gray-400 text-xs overflow-auto">
                                    {this.state.errorInfo.componentStack}
                                </pre>
                            </div>
                        )}
                        <button
                            onClick={() => window.location.reload()}
                            className="mt-6 px-6 py-3 bg-purple-600 hover:bg-purple-700 rounded-lg font-semibold"
                        >
                            Reload Page
                        </button>
                    </div>
                </div>
            );
        }

        // @ts-ignore - TypeScript config issue with method resolution
        return this.props.children;
    }
}

export default ErrorBoundary;
