import React, { useState, useCallback } from 'react';
import { useDropzone } from 'react-dropzone';
import { useNavigate } from 'react-router-dom';
import { useFinance } from '../context/FinanceContext';
import { functions, storage, auth } from '../config/firebase';
import { httpsCallable } from 'firebase/functions';
import { ref, uploadBytes } from 'firebase/storage';
import { AI_ENABLED, AI_DISABLED_MESSAGE } from '../config/features';
import { markDuplicates } from '../utils/duplicateDetection';

interface ParsedTransaction {
    date: string;
    description: string;
    amount: number;
    type: 'income' | 'expense' | 'transfer'; // Added 'transfer' type
    category: string;
    confidence?: number; // AI confidence score (0.0-1.0)
    isSelected: boolean;
    isDuplicate?: boolean;
}

type ProcessingStage = 'upload' | 'uploading' | 'processing' | 'review' | 'importing' | 'complete';

const ImportStatement: React.FC = () => {
    const navigate = useNavigate();
    const { addTransaction, transactions } = useFinance();

    const [stage, setStage] = useState<ProcessingStage>('upload');
    const [uploadedFile, setUploadedFile] = useState<File | null>(null);
    const [parsedTransactions, setParsedTransactions] = useState<ParsedTransaction[]>([]);
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);

    // File upload handler
    const onDrop = useCallback(async (acceptedFiles: File[]) => {
        if (acceptedFiles.length === 0) return;

        // Statement parsing is Gemini-only — there is no local fallback. Stop
        // here rather than one step later, so we do not upload the user's bank
        // statement to Storage for a parse that cannot run.
        if (!AI_ENABLED) {
            setError(AI_DISABLED_MESSAGE);
            return;
        }

        const file = acceptedFiles[0];
        setUploadedFile(file);
        setError(null);
        setIsProcessing(true);
        setStage('uploading');
        setProgress(10);

        try {
            if (!auth.currentUser) throw new Error("User not authenticated");

            // 1. Upload to Firebase Storage
            const timestamp = Date.now();
            const storagePath = `user-uploads/${auth.currentUser.uid}/${timestamp}_${file.name}`;
            const storageRef = ref(storage, storagePath);

            await uploadBytes(storageRef, file);
            setProgress(40);
            setStage('processing');

            // 2. Call Cloud Function with Storage Path
            const transactions = await parseTransactionsServerSide(storagePath, file.type);

            // 3. Detect duplicates
            const transactionsWithDuplicates = detectDuplicates(transactions);

            setParsedTransactions(transactionsWithDuplicates);
            setProgress(100);
            setStage('review');
        } catch (err: any) {
            if (import.meta.env.DEV) console.error("Import Error:", err);
            setError(err.message || 'Failed to process file');
            setStage('upload');
        } finally {
            setIsProcessing(false);
        }
    }, [transactions]);

    const { getRootProps, getInputProps, isDragActive } = useDropzone({
        onDrop,
        accept: {
            'application/pdf': ['.pdf'],
            'image/*': ['.jpg', '.jpeg', '.png', '.heic']
            // .docx/.doc removed: storage.rules only admits pdf|image/*,
            // and there is no server-side Word parser — uploads always failed.
        },
        maxSize: 10 * 1024 * 1024, // 10MB — must match storage.rules limit
        multiple: false
    } as any);

    // Parse transactions using Firebase Function (Server-Side)
    const parseTransactionsServerSide = async (storagePath: string, mimeType: string): Promise<ParsedTransaction[]> => {
        try {
            const parseBankStatement = httpsCallable(functions, 'parseBankStatement');
            // Timeout is handled on the server (300s), but client needs to wait. 
            // Default client timeout is usually 70s, but for 'onCall' it matches server config mostly.
            const result = await parseBankStatement({ storagePath, mimeType });
            const data = result.data as { transactions: ParsedTransaction[] };
            return data.transactions;
        } catch (error: any) {
            if (import.meta.env.DEV) console.error('Firebase Function Error:', error);
            // Improve error message for user
            if (error.code === 'deadline-exceeded') {
                throw new Error('Processing timed out. The file might be too large or complex.');
            }
            throw new Error(error.message || 'Failed to parse transactions.');
        }
    };

    // BL-O33: this was `.map()` wrapping `.some()`, so every imported row was
    // compared against the whole history, lowercasing both sides each time — about
    // 400,000 comparisons for a 200-row statement against two years of records, on
    // the main thread while the user waited. `markDuplicates` builds one Set and
    // looks each row up once. Its unit tests include a side-by-side run against the
    // original comparison to prove the answers are identical.
    const detectDuplicates = (newTransactions: ParsedTransaction[]): ParsedTransaction[] =>
        markDuplicates(newTransactions, transactions) as ParsedTransaction[];

    // Toggle transaction selection
    const toggleTransaction = (index: number) => {
        setParsedTransactions(prev => prev.map((tx, i) =>
            i === index ? { ...tx, isSelected: !tx.isSelected } : tx
        ));
    };

    // Update transaction field
    const updateTransaction = (index: number, field: keyof ParsedTransaction, value: any) => {
        setParsedTransactions(prev => prev.map((tx, i) =>
            i === index ? { ...tx, [field]: value } : tx
        ));
    };

    // Import selected transactions
    const handleImport = async () => {
        setStage('importing');
        setIsProcessing(true);

        const selected = parsedTransactions.filter(tx => tx.isSelected);

        try {
            // Count what actually landed. This loop used to run to completion and
            // then show "complete" unconditionally, so a statement where some rows
            // fell in a closed month reported a full import having written fewer.
            let imported = 0;
            const failedRows: ParsedTransaction[] = [];
            for (const tx of selected) {
                const logged = await addTransaction({
                    date: tx.date,
                    description: tx.description,
                    amount: tx.amount,
                    category: tx.category,
                    type: tx.type
                });
                if (logged.ok) imported++;
                else failedRows.push(tx);
            }

            if (failedRows.length > 0) {
                // Deselect everything that DID land before going back to review.
                // Without this the rows that succeeded are still ticked, and the
                // obvious next action — press Import again — writes them a second
                // time, duplicating real money.
                const stillFailed = new Set(failedRows);
                setParsedTransactions(prev =>
                    prev.map(tx => (tx.isSelected && !stillFailed.has(tx) ? { ...tx, isSelected: false } : tx))
                );

                const names = failedRows.map(t => t.description);
                setError(
                    `Imported ${imported} of ${selected.length}. ${failedRows.length} could not be saved ` +
                    `(most often a closed month): ${names.slice(0, 3).join(', ')}` +
                    `${names.length > 3 ? `, and ${names.length - 3} more` : ''}. ` +
                    `The rows that saved have been unticked, so importing again will not duplicate them.`
                );
                setStage('review');
                return;
            }

            setStage('complete');
            setTimeout(() => {
                void navigate('/expenses');
            }, 2000);
        } catch (err: any) {
            setError('Failed to import transactions: ' + err.message);
            setStage('review');
        } finally {
            setIsProcessing(false);
        }
    };

    const selectedCount = parsedTransactions.filter(tx => tx.isSelected).length;

    return (
        <>
            <header className="flex flex-col md:flex-row md:items-center justify-between border-b border-[var(--color-surface-border)] px-6 py-5 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] z-10 shrink-0">
                <div>
                    <h2 className="text-2xl font-bold text-[var(--color-text-main)]">Import Bank Statement</h2>
                    <p className="text-sm text-[var(--color-text-muted)]">Upload PDF, images, or Word documents to extract transactions</p>
                </div>
                <button
                    onClick={() => navigate(-1)}
                    className="mt-4 md:mt-0 px-4 py-2 text-sm font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] transition-colors"
                >
                    ← Back
                </button>
            </header>

            <main className="flex-1 overflow-y-auto p-4 md:p-8">
                <div className="max-w-4xl mx-auto">

                    {/* Upload Stage */}
                    {stage === 'upload' && (
                        <div className="space-y-6">
                            <div
                                {...getRootProps()}
                                className={`border-2 border-dashed rounded-2xl p-12 text-center cursor-pointer transition-all ${isDragActive
                                    ? 'border-primary bg-primary/5'
                                    : 'border-[var(--color-surface-border)] hover:border-primary/50 hover:bg-[var(--color-surface-highlight)]'
                                    }`}
                            >
                                <input {...getInputProps()} />
                                <span className="material-symbols-outlined text-6xl text-primary mb-4 block">upload_file</span>
                                <h3 className="text-xl font-bold text-[var(--color-text-main)] mb-2">
                                    {isDragActive ? 'Drop file here' : 'Drag & drop your bank statement'}
                                </h3>
                                <p className="text-sm text-[var(--color-text-muted)] mb-4">
                                    or click to browse
                                </p>
                                <div className="flex items-center justify-center gap-4 text-xs text-[var(--color-text-muted)]">
                                    <span>📄 PDF</span>
                                    <span>📷 JPG/PNG</span>
                                    <span>📝 DOCX</span>
                                    <span className="text-[var(--color-text-muted)]">Max 25MB</span>
                                </div>
                            </div>

                            {error && (
                                <div className="p-4 rounded-lg bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400">
                                    <p className="font-bold">Error</p>
                                    <p className="text-sm">{error}</p>
                                </div>
                            )}

                            <div className="p-6 rounded-2xl bg-blue-500/5 border border-blue-500/20">
                                <h4 className="font-bold text-[var(--color-text-main)] mb-2 flex items-center gap-2">
                                    <span className="material-symbols-outlined text-blue-500">info</span>
                                    How it works
                                </h4>
                                <ol className="text-sm text-[var(--color-text-muted)] space-y-1 list-decimal list-inside">
                                    <li>Upload your bank statement (PDF, image, or Word document)</li>
                                    <li>AI extracts and parses all transactions automatically</li>
                                    <li>Review and edit transactions before importing</li>
                                    <li>Bulk import to your expense tracker</li>
                                </ol>
                            </div>
                        </div>
                    )}

                    {/* Processing Stages */}
                    {(stage === 'uploading' || stage === 'processing') && (
                        <div className="space-y-6">
                            <div className="p-8 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] text-center">
                                <div className="size-16 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-4 animate-pulse">
                                    <span className="material-symbols-outlined text-primary text-3xl">
                                        {stage === 'uploading' ? 'cloud_upload' : 'psychology'}
                                    </span>
                                </div>
                                <h3 className="text-xl font-bold text-[var(--color-text-main)] mb-2">
                                    {stage === 'uploading' ? 'Uploading file...' : 'Analyzing statement with AI...'}
                                </h3>
                                <p className="text-sm text-[var(--color-text-muted)] mb-6">
                                    {uploadedFile?.name}
                                </p>
                                <div className="w-full bg-[var(--color-surface-border)] rounded-full h-2 overflow-hidden">
                                    <div
                                        className="h-full bg-primary transition-all duration-500"
                                        style={{ width: `${progress}%` }}
                                    />
                                </div>
                                <p className="text-xs text-[var(--color-text-muted)] mt-2">{progress}%</p>
                            </div>
                        </div>
                    )}

                    {/* Review Stage */}
                    {stage === 'review' && (
                        <div className="space-y-6">
                            <div className="flex items-center justify-between p-4 rounded-lg bg-green-500/10 border border-green-500/20">
                                <div className="flex items-center gap-3">
                                    <span className="material-symbols-outlined text-green-500">check_circle</span>
                                    <div>
                                        <p className="font-bold text-[var(--color-text-main)]">
                                            Found {parsedTransactions.length} transactions
                                        </p>
                                        <p className="text-xs text-[var(--color-text-muted)]">
                                            {selectedCount} selected • {parsedTransactions.filter(tx => tx.isDuplicate).length} duplicates • {parsedTransactions.filter(tx => tx.type === 'transfer').length} transfers (auto-deselected)
                                        </p>
                                    </div>
                                </div>
                                <button
                                    onClick={handleImport}
                                    disabled={selectedCount === 0}
                                    className="px-6 py-3 bg-primary hover:bg-primary-dark text-white rounded-lg font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    Import {selectedCount} Transaction{selectedCount !== 1 ? 's' : ''}
                                </button>
                            </div>

                            <div className="space-y-2">
                                {parsedTransactions.map((tx, index) => (
                                    <div
                                        key={index}
                                        className={`p-4 rounded-lg border transition-all ${tx.type === 'transfer'
                                            ? 'bg-purple-500/5 border-purple-500/20'
                                            : tx.isDuplicate
                                                ? 'bg-yellow-500/5 border-yellow-500/20'
                                                : tx.isSelected
                                                    ? 'bg-[var(--color-background-surface)] border-primary/30'
                                                    : 'bg-[var(--color-background-surface)] border-[var(--color-surface-border)] opacity-50'
                                            }`}
                                    >
                                        <div className="flex items-start gap-4">
                                            <input
                                                type="checkbox"
                                                checked={tx.isSelected}
                                                onChange={() => toggleTransaction(index)}
                                                className="mt-1"
                                            />
                                            <div className="flex-1 space-y-3">
                                                {/* Transfer Badge & Confidence Score */}
                                                {(tx.type === 'transfer' || tx.confidence) && (
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        {tx.type === 'transfer' && (
                                                            <span className="inline-flex items-center gap-1 px-2 py-1 bg-purple-500/10 border border-purple-500/20 text-purple-600 dark:text-purple-400 rounded-md text-xs font-medium">
                                                                <span className="material-symbols-outlined text-sm">swap_horiz</span>
                                                                Transfer
                                                            </span>
                                                        )}
                                                        {tx.confidence && (
                                                            <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs ${tx.confidence >= 0.8
                                                                ? 'bg-green-500/10 text-green-600 dark:text-green-400'
                                                                : tx.confidence >= 0.5
                                                                    ? 'bg-yellow-500/10 text-yellow-600 dark:text-yellow-400'
                                                                    : 'bg-red-500/10 text-red-600 dark:text-red-400'
                                                                }`}>
                                                                {(tx.confidence * 100).toFixed(0)}% confident
                                                            </span>
                                                        )}
                                                    </div>
                                                )}

                                                {/* Transaction Fields */}
                                                <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                                                    <input
                                                        type="date"
                                                        value={tx.date}
                                                        onChange={(e) => updateTransaction(index, 'date', e.target.value)}
                                                        className="px-3 py-2 bg-[var(--color-background-light)] border border-[var(--color-surface-border)] rounded-lg text-sm"
                                                    />
                                                    <input
                                                        type="text"
                                                        value={tx.description}
                                                        onChange={(e) => updateTransaction(index, 'description', e.target.value)}
                                                        className="px-3 py-2 bg-[var(--color-background-light)] border border-[var(--color-surface-border)] rounded-lg text-sm"
                                                    />

                                                    {/* Type Selector */}
                                                    <select
                                                        value={tx.type}
                                                        onChange={(e) => updateTransaction(index, 'type', e.target.value)}
                                                        className="px-3 py-2 bg-[var(--color-background-light)] border border-[var(--color-surface-border)] rounded-lg text-sm"
                                                    >
                                                        <option value="income">Income</option>
                                                        <option value="expense">Expense</option>
                                                        <option value="transfer">Transfer</option>
                                                    </select>

                                                    {/* Category Selector */}
                                                    <select
                                                        value={tx.category}
                                                        onChange={(e) => updateTransaction(index, 'category', e.target.value)}
                                                        className="px-3 py-2 bg-[var(--color-background-light)] border border-[var(--color-surface-border)] rounded-lg text-sm"
                                                    >
                                                        {tx.type === 'transfer' ? (
                                                            <>
                                                                <option value="Transfer - Internal">Transfer - Internal</option>
                                                                <option value="Transfer - External">Transfer - External</option>
                                                            </>
                                                        ) : tx.type === 'income' ? (
                                                            <>
                                                                <option value="Salary">Salary</option>
                                                                <option value="Freelance">Freelance</option>
                                                                <option value="Investment">Investment</option>
                                                                <option value="Other">Other</option>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <option value="Groceries">Groceries</option>
                                                                <option value="Dining Out">Dining Out</option>
                                                                <option value="Transportation">Transportation</option>
                                                                <option value="Utilities">Utilities</option>
                                                                <option value="Entertainment">Entertainment</option>
                                                                <option value="Shopping">Shopping</option>
                                                                <option value="Healthcare">Healthcare</option>
                                                                <option value="Rent & Housing">Rent & Housing</option>
                                                                <option value="Other">Other</option>
                                                            </>
                                                        )}
                                                    </select>

                                                    {/* Amount */}
                                                    <div className="flex items-center gap-2">
                                                        <input
                                                            type="number"
                                                            step="0.01"
                                                            value={tx.amount}
                                                            onChange={(e) => updateTransaction(index, 'amount', parseFloat(e.target.value))}
                                                            className="flex-1 px-3 py-2 bg-[var(--color-background-light)] border border-[var(--color-surface-border)] rounded-lg text-sm"
                                                        />
                                                        {tx.isDuplicate && (
                                                            <span className="material-symbols-outlined text-yellow-500 text-sm" title="Possible duplicate">
                                                                warning
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Complete Stage */}
                    {stage === 'complete' && (
                        <div className="p-12 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] text-center">
                            <div className="size-20 rounded-full bg-green-500/10 flex items-center justify-center mx-auto mb-4">
                                <span className="material-symbols-outlined text-green-500 text-4xl">check_circle</span>
                            </div>
                            <h3 className="text-2xl font-bold text-[var(--color-text-main)] mb-2">Import Complete!</h3>
                            <p className="text-sm text-[var(--color-text-muted)]">
                                {selectedCount} transactions imported successfully
                            </p>
                            <p className="text-xs text-[var(--color-text-muted)] mt-2">Redirecting to expenses...</p>
                        </div>
                    )}
                </div>
            </main>
        </>
    );
};

export default ImportStatement;
