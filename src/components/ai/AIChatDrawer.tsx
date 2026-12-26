import React, { useState, useRef, useEffect } from 'react';
import { sendChatMessage, buildChatContext, ContextType } from '../../services/ai/cloudAIService';
import { AI_ENABLED, AI_DISABLED_MESSAGE } from '../../config/features';
import { useFinance } from '../../context/FinanceContext';
import { X, Send, AlertCircle, Loader2, Bot, User } from 'lucide-react';

interface ChatMessage {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: Date;
}

interface AIChatDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    contextType?: ContextType;
}

const EXAMPLE_PROMPTS = [
    "How much did I spend on dining last month?",
    "Am I on track with my savings goals?",
    "What subscriptions can I cut?",
    "Give me a financial health check.",
];

const AIChatDrawer: React.FC<AIChatDrawerProps> = ({
    isOpen,
    onClose,
    contextType: initialContextType = 'full_audit'
}) => {
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [input, setInput] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [contextType, setContextType] = useState<ContextType>(initialContextType);

    // BL-O46: the assistant used to receive no financial data at all — the
    // client sent the context LABEL in the field the server reads as the data.
    // The finance state is already loaded here by the context's listeners, so
    // there is nothing extra to fetch.
    const { transactions, budgets, goals, subscriptions, debts, spendingDebts, accounts, sinkingFunds } = useFinance();
    const messagesEndRef = useRef<HTMLDivElement>(null);

    const scrollToBottom = () => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    };

    useEffect(() => {
        scrollToBottom();
    }, [messages]);

    // Update context when prop changes
    useEffect(() => {
        setContextType(initialContextType);
    }, [initialContextType]);

    const handleSend = async (messageText?: string) => {
        const text = messageText || input.trim();
        if (!text || isLoading) return;

        const userMessage: ChatMessage = {
            id: Date.now().toString(),
            role: 'user',
            content: text,
            timestamp: new Date(),
        };

        setMessages(prev => [...prev, userMessage]);
        setInput('');
        setError(null);
        setIsLoading(true);

        try {
            const contextData = buildChatContext(contextType, {
                transactions, budgets, goals, subscriptions, debts, spendingDebts, accounts, sinkingFunds
            });
            const reply = await sendChatMessage(text, contextType, contextData);
            const aiMessage: ChatMessage = {
                id: (Date.now() + 1).toString(),
                role: 'assistant',
                content: reply,
                timestamp: new Date(),
            };
            setMessages(prev => [...prev, aiMessage]);
        } catch (err: any) {
            setError(err.message || 'Something went wrong.');
        } finally {
            setIsLoading(false);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void handleSend();
        }
    };

    if (!isOpen) return null;

    return (
        <>
            {/* Backdrop */}
            <div
                className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40 transition-opacity"
                onClick={onClose}
            />

            {/* Drawer */}
            <div
                className={`
                    fixed bottom-0 left-0 right-0 z-50
                    h-[70vh] md:h-[60vh]
                    bg-[var(--color-background-surface)] 
                    border-t border-[var(--color-surface-border)]
                    rounded-t-3xl shadow-2xl
                    flex flex-col
                    transform transition-transform duration-300 ease-out
                    ${isOpen ? 'translate-y-0' : 'translate-y-full'}
                `}
            >
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-surface-border)]">
                    <div className="flex items-center gap-3">
                        <div className="size-8 rounded-lg bg-gradient-to-br from-purple-500 to-pink-500 flex items-center justify-center">
                            <Bot className="text-white" size={16} />
                        </div>
                        <div>
                            <h3 className="text-sm font-bold text-[var(--color-text-main)]">Purple Planner AI</h3>
                            <p className="text-[10px] text-[var(--color-text-muted)]">Ask anything about your finances</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        {/* Context Selector */}
                        <select
                            value={contextType}
                            onChange={(e) => setContextType(e.target.value as ContextType)}
                            className="bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg px-2 py-1 text-xs text-[var(--color-text-main)] focus:outline-none focus:ring-1 focus:ring-primary"
                        >
                            <option value="full_audit">Full Analysis</option>
                            <option value="transactions">Transactions</option>
                            <option value="budget">Budget</option>
                            <option value="goals">Goals</option>
                            <option value="general">General</option>
                        </select>
                        <button
                            onClick={onClose}
                            className="p-1.5 rounded-lg hover:bg-[var(--color-surface-border)] transition-colors"
                        >
                            <X size={18} className="text-[var(--color-text-muted)]" />
                        </button>
                    </div>
                </div>

                {/* Messages */}
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                    {messages.length === 0 && (
                        <div className="flex flex-col items-center justify-center h-full text-center">
                            <p className="text-sm text-[var(--color-text-muted)] mb-4">
                                Try one of these prompts:
                            </p>
                            <div className="flex flex-wrap justify-center gap-2 max-w-md">
                                {EXAMPLE_PROMPTS.map((prompt, idx) => (
                                    <button
                                        key={idx}
                                        onClick={() => handleSend(prompt)}
                                        className="px-3 py-1.5 text-xs bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-full text-[var(--color-text-muted)] hover:border-primary hover:text-primary transition-colors"
                                    >
                                        {prompt}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {messages.map((msg) => (
                        <div
                            key={msg.id}
                            className={`flex gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                        >
                            {msg.role === 'assistant' && (
                                <div className="size-6 rounded-full bg-gradient-to-br from-purple-500 to-pink-500 flex items-center justify-center shrink-0">
                                    <Bot className="text-white" size={12} />
                                </div>
                            )}
                            <div
                                className={`max-w-[80%] p-3 rounded-xl text-sm whitespace-pre-wrap ${msg.role === 'user'
                                        ? 'bg-primary text-white rounded-br-none'
                                        : 'bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] rounded-bl-none'
                                    }`}
                            >
                                {msg.content}
                            </div>
                            {msg.role === 'user' && (
                                <div className="size-6 rounded-full bg-[var(--color-surface-border)] flex items-center justify-center shrink-0">
                                    <User className="text-[var(--color-text-muted)]" size={12} />
                                </div>
                            )}
                        </div>
                    ))}

                    {isLoading && (
                        <div className="flex gap-2 justify-start">
                            <div className="size-6 rounded-full bg-gradient-to-br from-purple-500 to-pink-500 flex items-center justify-center shrink-0">
                                <Bot className="text-white" size={12} />
                            </div>
                            <div className="p-3 rounded-xl bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-bl-none">
                                <Loader2 className="animate-spin text-primary" size={16} />
                            </div>
                        </div>
                    )}

                    <div ref={messagesEndRef} />
                </div>

                {/* Error */}
                {error && (
                    <div className="mx-4 mb-2 p-2 bg-red-500/10 border border-red-500/30 rounded-lg flex items-center gap-2 text-red-500 text-xs">
                        <AlertCircle size={14} />
                        {error}
                    </div>
                )}

                {/* Input */}
                <div className="border-t border-[var(--color-surface-border)] p-3 bg-[var(--color-background-surface)]">
                    {!AI_ENABLED && (
                        <p className="mb-2 text-xs text-[var(--color-text-muted)]">
                            {AI_DISABLED_MESSAGE}
                        </p>
                    )}
                    <div className="flex gap-2">
                        <input
                            type="text"
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder={AI_ENABLED ? "Ask about your finances..." : "AI is paused right now"}
                            disabled={isLoading || !AI_ENABLED}
                            className="flex-1 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-3 py-2 text-sm text-[var(--color-text-main)] placeholder-[var(--color-text-muted)] focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-50"
                        />
                        <button
                            onClick={() => handleSend()}
                            disabled={!input.trim() || isLoading || !AI_ENABLED}
                            className="px-3 py-2 bg-primary hover:bg-primary-dark text-white rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            <Send size={16} />
                        </button>
                    </div>
                </div>
            </div>
        </>
    );
};

export default AIChatDrawer;
