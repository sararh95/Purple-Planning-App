import React from 'react';
import { Sparkles } from 'lucide-react';

interface AIChatFABProps {
    onClick: () => void;
    isOpen: boolean;
}

const AIChatFAB: React.FC<AIChatFABProps> = ({ onClick, isOpen }) => {
    return (
        <button
            onClick={onClick}
            className={`
                fixed bottom-6 right-6 z-50
                size-14 rounded-full
                bg-gradient-to-br from-purple-500 to-pink-500
                text-white shadow-lg shadow-purple-500/30
                flex items-center justify-center
                transition-all duration-300 ease-out
                hover:scale-110 hover:shadow-purple-500/50
                active:scale-95
                ${isOpen ? 'rotate-45' : ''}
                ${!isOpen ? 'animate-pulse-subtle' : ''}
            `}
            aria-label={isOpen ? 'Close AI Chat' : 'Open AI Chat'}
        >
            <Sparkles
                size={24}
                className={`transition-transform duration-300 ${isOpen ? 'rotate-45' : ''}`}
            />
        </button>
    );
};

export default AIChatFAB;
