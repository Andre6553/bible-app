import { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import { searchVerses, getVerseReference, getBooks, getVerseByReference, getUserId } from '../services/bibleService';
import { useSettings } from '../context/SettingsContext';
import SearchHelpModal from './SearchHelpModal';
import { askBibleQuestion, getUserRemainingQuota, performSemanticSearch, getAIHistory } from '../services/aiService';
import { getLocalizedBookName } from '../constants/bookNames';
import { saveBulkHighlights, removeBulkHighlights, getAllHighlights, saveHighlightsIfMissing } from '../services/highlightService';
import {
    AI_SEARCH_HIGHLIGHT_COLOR,
    extractVerseReferencesFromConversation,
    parseSingleCitation,
    referencesToHighlightVerses,
    splitTextWithVerseLinks,
} from '../utils/aiVerseReferences';
import ColorPickerModal from './ColorPickerModal';
import TutorialOverlay from './TutorialOverlay';
import { useBackButton } from './BackButtonHandler';
import { copyToClipboard } from '../utils/appUtils';
import { shouldShowSubscriptionPromo } from '../utils/subscription';
import { useFreeMode } from '../context/FreeModeContext';
import { useVisualViewportFit } from '../utils/useVisualViewportFit';

const AI_SESSION_KEY = 'bible_ai_session';
const AI_RETURN_KEY = 'bible_ai_return';

function persistAiSessionSnapshot({ question, response, conversation, showModal, expanded }) {
    sessionStorage.setItem(AI_SESSION_KEY, JSON.stringify({
        question,
        response,
        conversation,
        showModal,
        expanded,
        timestamp: Date.now(),
    }));
}

function readAiSessionSnapshot() {
    try {
        const savedAI = sessionStorage.getItem(AI_SESSION_KEY);
        if (!savedAI) return null;
        const parsed = JSON.parse(savedAI);
        if (Date.now() - parsed.timestamp >= 3600000) return null;
        return parsed;
    } catch (e) {
        return null;
    }
}

function normalizeAiHistoryQuestion(question = '') {
    return String(question).trim().toLowerCase();
}

function buildConversationFromHistoryItem(item) {
    if (Array.isArray(item?.conversation) && item.conversation.length > 0) {
        return item.conversation;
    }
    if (item?.question && item?.answer) {
        return [
            { role: 'user', content: item.question },
            { role: 'ai', content: item.answer },
        ];
    }
    return [];
}

function mergeAiHistory(localHistory = [], remoteHistory = []) {
    const merged = new Map();

    const upsert = (item) => {
        if (!item?.question) return;
        const key = normalizeAiHistoryQuestion(item.question);
        const existing = merged.get(key);
        const conversation = buildConversationFromHistoryItem(item);
        const existingConversation = buildConversationFromHistoryItem(existing);
        const timestamp = Math.max(
            existing?.timestamp || 0,
            item?.timestamp ? new Date(item.timestamp).getTime() : 0
        );

        if (!existing || conversation.length >= existingConversation.length) {
            merged.set(key, {
                ...existing,
                ...item,
                conversation: conversation.length >= existingConversation.length ? conversation : existingConversation,
                answer: item.answer || existing?.answer || conversation.at(-1)?.content || '',
                timestamp,
            });
        }
    };

    remoteHistory.forEach(upsert);
    localHistory.forEach(upsert);

    return Array.from(merged.values())
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
        .slice(0, 20);
}

function stripAiCitationMarkers(text = '') {
    return String(text).replace(/\[\[/g, '').replace(/\]\]/g, '');
}

function formatConversationForCopy(conversation, labels) {
    return conversation
        .map((turn) => {
            const label = turn.role === 'user' ? labels.you : labels.ai;
            return `${label}: ${stripAiCitationMarkers(turn.content)}`;
        })
        .join('\n\n');
}

// Premium AI Icon Component
const AIIcon = ({ className = "" }) => (
    <div className={`premium-ai-icon-wrapper ${className}`}>
        <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" className="premium-ai-icon">
            <path d="M12 2L14.85 8.21L21.65 9.24L16.73 14.12L17.89 20.91L12 17.77L6.11 20.91L7.27 14.12L2.35 9.24L9.15 8.21L12 2Z" fill="url(#aiPremiumGradient)" />
            <circle cx="12" cy="12" r="5" fill="white" fillOpacity="0.2" />
            <circle cx="12" cy="12" r="2" fill="white" />
            <defs>
                <linearGradient id="aiPremiumGradient" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
                    <stop stopColor="var(--accent-primary)" />
                    <stop offset="1" stopColor="#a855f7" />
                </linearGradient>
            </defs>
        </svg>
    </div>
);

function Search({ currentVersion, versions }) {
    const isSearchingRef = useRef(false);
    const [searchParams, setSearchParams] = useSearchParams();
    const location = useLocation();
    const [searchQuery, setSearchQuery] = useState(searchParams.get('q') || '');
    const [searchVersion, setSearchVersion] = useState(searchParams.get('version') || 'all');
    const [searchTestament, setSearchTestament] = useState(searchParams.get('testament') || 'all');
    const [results, setResults] = useState([]);
    const [loading, setLoading] = useState(false);
    const [hasSearched, setHasSearched] = useState(false);
    const { settings, profile, profileLoading, user } = useSettings();
    const { freeMode } = useFreeMode();

    // Localization
    const isAf = settings.language === 'af';

    const navigate = useNavigate();
    const [history, setHistory] = useState([]);
    const [showHistory, setShowHistory] = useState(false);
    const [isHistoryEditMode, setIsHistoryEditMode] = useState(false);

    // AI Research State
    const [showAIModal, setShowAIModal] = useState(false);
    const [showKeywordModal, setShowKeywordModal] = useState(false);
    const [aiQuestion, setAiQuestion] = useState('');
    const [aiResponse, setAiResponse] = useState(null);
    const [aiLoading, setAiLoading] = useState(false);
    // Conversation thread for follow-up questions: [{role:'user'|'ai', content:string}]
    const [aiConversation, setAiConversation] = useState([]);
    const [followUpQuestion, setFollowUpQuestion] = useState('');
    const [followUpLoading, setFollowUpLoading] = useState(false);
    const [quotaInfo, setQuotaInfo] = useState({ remaining: 0, quota: 10 });
    const [allBooks, setAllBooks] = useState([]); // For citation lookup
    const [aiHistory, setAiHistory] = useState([]); // AI Q&A history
    const [showAIHistory, setShowAIHistory] = useState(false); // Toggle for history section
    const [showShortcutMenu, setShowShortcutMenu] = useState(false); // Shortcut popup
    const [showMainShortcutMenu, setShowMainShortcutMenu] = useState(false); // Main search shortcut popup
    const [isAnswerExpanded, setIsAnswerExpanded] = useState(false); // Fullscreen answer mode
    const [copyStatus, setCopyStatus] = useState('Copy'); // 'Copy' or 'Copied!'
    const [aiChatVerseRefs, setAiChatVerseRefs] = useState([]);
    const aiHighlightedVersesRef = useRef(new Set());
    const aiModalRef = useRef(null);
    const followUpInputRef = useRef(null);
    const [showHelpModal, setShowHelpModal] = useState(false);
    const [searchMode, setSearchMode] = useState('exact'); // 'exact' or 'semantic'
    const [semanticResults, setSemanticResults] = useState([]); // Verses with AI reasons
    const [semanticSummary, setSemanticSummary] = useState(''); // AI biblical reflection
    const [currentUserId, setCurrentUserId] = useState(null);
    const [showMobileResults, setShowMobileResults] = useState(false);
    const [isVerseShortcutResponse, setIsVerseShortcutResponse] = useState(false); // Track if current AI response is from /Bible Verse

    // Bulk Highlight State
    const [selectedVerses, setSelectedVerses] = useState(new Set());
    const [isSelectMode, setIsSelectMode] = useState(false);
    const [showColorPicker, setShowColorPicker] = useState(false);
    const [isTutorialOpen, setIsTutorialOpen] = useState(false);
    const [isTutorialMode, setIsTutorialMode] = useState(false);
    const [tutorialStepIdx, setTutorialStepIdx] = useState(0);

    const useAiKeyboardViewportFit = showAIModal && isAnswerExpanded && aiConversation.length > 0;
    useVisualViewportFit(useAiKeyboardViewportFit, aiModalRef);

    // Context-Aware Tutorial Jumps
    useEffect(() => {
        if (!isTutorialMode || !isTutorialOpen) return;

        // 1. If AI Modal is opened, jump to AI Intro (Index 8)
        if (showAIModal && tutorialStepIdx < 8) {
            setTutorialStepIdx(8);
            return;
        }

        // 2. If AI Modal is closed, but we were in AI steps, go back or to results
        if (!showAIModal && tutorialStepIdx >= 8 && tutorialStepIdx <= 11) {
            if (hasSearched) {
                setTutorialStepIdx(12);
            } else {
                setTutorialStepIdx(0);
            }
            return;
        }

        // 3. If Search completes and we have results, jump to Results Area (Index 12)
        // Only jump if we are currently on the input/filter steps (0-7)
        if (hasSearched && !showAIModal && tutorialStepIdx < 12) {
            setTutorialStepIdx(12);
            return;
        }
    }, [showAIModal, hasSearched, isTutorialMode, isTutorialOpen]);

    const tutorialSteps = [
        {
            target: '#tutorial-search-input',
            title: settings.language === 'af' ? 'Soek die Woord' : 'Search the Word',
            content: settings.language === 'af'
                ? 'Tik op Presiese Soektog of Konsep-soektog om die volskerm-soekbladsy oop te maak. Tik jou vraag daar.'
                : 'Tap Exact Search or Concept Search to open the full-screen search page, then type your query there.'
        },
        {
            target: '#tutorial-search-mode',
            title: settings.language === 'af' ? 'Soek-Modusse' : 'Search Modes',
            content: settings.language === 'af'
                ? 'Hier kan jy kies tussen "Presies" vir spesifieke woorde, of "Konsep" vir Bybelsoek wat temas verstaan.'
                : 'Here you can choose between "Exact" for specific words, or "Concept" for Bible Search that understands themes.'
        },
        {
            target: '#tutorial-ai-research',
            title: settings.language === 'af' ? 'Bybelsoek' : 'Bible Search',
            content: settings.language === 'af'
                ? 'Stel diep vrae vir historiese en teologiese konteks. Dit gaan verder as net soek.'
                : 'Ask deep questions for historical and theological context. This goes beyond just searching.'
        },
        {
            target: '#tutorial-search-btn',
            title: settings.language === 'af' ? 'Presiese Soek' : 'Exact Match Search',
            content: settings.language === 'af'
                ? 'Wanneer in "Presies" modus, vind hierdie knoppie verse met jou eksakte woorde.'
                : 'When in "Exact" mode, this button finds verses with your exact words.'
        },
        {
            target: '#tutorial-search-btn',
            title: settings.language === 'af' ? 'Konsep Soek' : 'Concept Search',
            content: settings.language === 'af'
                ? 'Wanneer in "Konsep" modus, vind hierdie knoppie verse wat by jou tema pas, selfs sonder dieselfde woorde.'
                : 'When in "Concept" mode, this button finds verses that match your theme, even without the same words.'
        },
        {
            target: '#tutorial-versions',
            title: settings.language === 'af' ? 'Vertalings' : 'Versions',
            content: settings.language === 'af'
                ? 'Kies uit verskeie Bybelvertalings om die teks te vergelyk.'
                : 'Select from various Bible translations to compare the text.'
        },
        {
            target: '#tutorial-testaments',
            title: settings.language === 'af' ? 'Testamente' : 'Testament',
            content: settings.language === 'af'
                ? 'Beperk jou soektog tot die Ou of Nuwe Testament.'
                : 'Limit your search to the Old or New Testament.'
        },
        {
            target: '#tutorial-recent-chips',
            title: settings.language === 'af' ? 'Onlangse Geheue' : 'Recent Memory',
            content: settings.language === 'af'
                ? 'Klik op hierdie skyfies om vinnig terug te keer na jou onlangse soektogte.'
                : 'Click on these chips to quickly return to your recent searches.'
        },
        {
            target: '.ai-research-modal',
            title: settings.language === 'af' ? 'Bybelsoek Gevorderd' : 'Bible Search Advanced',
            content: settings.language === 'af'
                ? 'Welkom by die Bybelsoek sentrum. Hier kan jy dieper delf in die Skrif.'
                : 'Welcome to the Bible Search center. Here you can delve deeper into Scripture.'
        },
        {
            target: '#tutorial-ai-shortcuts-modal',
            title: settings.language === 'af' ? 'Vinnige Bevel Kortpaaie' : 'Quick Command Shortcuts',
            content: settings.language === 'af'
                ? 'Tik "/" om kortpaaie te sien: /meaning (woord betekenis), /story (storie vertel), /greek (Griekse konteks), /archeology (argetologiese vondste), /devotional (dagstukkie).'
                : 'Type "/" to see shortcuts: /meaning (word meaning), /story (storytelling), /greek (Greek context), /archeology (archaeological finds), /devotional (daily reading).'
        },
        {
            target: '#tutorial-ai-quota',
            title: settings.language === 'af' ? 'Daaglikse Kwota' : 'Daily Quota',
            content: settings.language === 'af'
                ? 'Gratis gebruikers het n daaglikse limiet. Intekenare geniet onbeperkte Bybelsoek-vrae.'
                : 'Free users have a daily limit. Subscribers enjoy unlimited Bible Search questions.'
        },
        {
            target: '#tutorial-ai-history-modal',
            title: settings.language === 'af' ? 'Bybelsoek Geskiedenis' : 'Bible Search History',
            content: settings.language === 'af'
                ? 'Bekyk jou vorige vrae en antwoorde hier om jou studie later voort te sit.'
                : 'View your previous questions and answers here to continue your study later.'
        },
        {
            target: '#tutorial-results-area',
            title: settings.language === 'af' ? 'Soek-Resultate' : 'Search Results',
            content: settings.language === 'af'
                ? 'Hier kan jy al die verse sien wat by jou soektog pas. Blaai deur om die regte skrifgedeelte te vind.'
                : 'Here you can see all the verses matching your search. Scroll through to find the right scripture.'
        },
        {
            target: '#tutorial-verse-select',
            title: settings.language === 'af' ? 'Kies Verse' : 'Select Verses',
            content: settings.language === 'af'
                ? 'Klik op die boksie regs van n vers om dit te kies vir vinnige aksies.'
                : 'Click the checkbox on the right of a verse to select it for quick actions.'
        },
        {
            target: '#tutorial-select-all',
            title: settings.language === 'af' ? 'Kies Alles' : 'Select All',
            content: settings.language === 'af'
                ? 'Gebruik hierdie om vinnig alle sigbare resultate gelyktydig te kies.'
                : 'Use this to quickly select all visible results at once.'
        },
        {
            target: '#tutorial-bulk-highlight',
            title: settings.language === 'af' ? 'Merk-Gereedskap' : 'Highlighting Tool',
            content: settings.language === 'af'
                ? 'Op PC kan jy op n kleur regs-klik om dit n naam te gee. Op selfoon tik jy net vir vinnige merking.'
                : 'On PC, you can right-click a color to rename it. On mobile, just tap for quick highlighting.'
        },
        {
            target: '#tutorial-highlight-discovery',
            title: settings.language === 'af' ? 'Vind jou Merke' : 'Find your Highlights',
            content: settings.language === 'af'
                ? 'Al jou gekleurde verse word veilig op jou profielblad bewaar. Kom ons gaan kyk waar dit is!'
                : 'All your colored verses are safely stored on your profile page. Let\'s go see where they are!'
        }
    ];

    // Toggle single verse selection
    const toggleVerseSelection = (verseKey, e) => {
        e.stopPropagation(); // Prevent navigation
        const newSet = new Set(selectedVerses);
        if (newSet.has(verseKey)) {
            newSet.delete(verseKey);
        } else {
            newSet.add(verseKey);
        }
        setSelectedVerses(newSet);
        setIsSelectMode(newSet.size > 0);
    };

    // Select/Deselect All visible results
    const handleSelectAll = () => {
        const targetResults = searchMode === 'semantic' ? semanticResults : results;
        if (selectedVerses.size === targetResults.length) {
            setSelectedVerses(new Set());
            setIsSelectMode(false);
        } else {
            const newSet = new Set();
            targetResults.forEach(v => {
                // Unique key: BookID-Chapter-Verse-Version
                const key = `${v.books.id}-${v.chapter}-${v.verse}-${v.version}`;
                newSet.add(key);
            });
            setSelectedVerses(newSet);
            setIsSelectMode(true);
        }
    };

    const handleBulkHighlight = async (color) => {
        setShowColorPicker(false);
        if (selectedVerses.size === 0) return;

        const targetResults = searchMode === 'semantic' ? semanticResults : results;
        const versesToHighlight = [];

        targetResults.forEach(v => {
            const key = `${v.books.id}-${v.chapter}-${v.verse}-${v.version}`;
            if (selectedVerses.has(key)) {
                versesToHighlight.push({
                    bookId: v.books.id,
                    chapter: v.chapter,
                    verse: v.verse,
                    version: v.version
                });
            }
        });


        let result;
        if (color === 'REMOVE') {
            result = await removeBulkHighlights(versesToHighlight);
        } else {
            // [MODIFIED] Pass the current search query as the specific 'label' for these highlights
            // This allows us to distinguish between "Glo" and "Bely" even if they share a color
            result = await saveBulkHighlights(versesToHighlight, color, searchQuery);
        }

        if (result.success) {
            // Success! Clear selection
            setSelectedVerses(new Set());
            setIsSelectMode(false);
            // Optional: Show toast or feedback
            const msg = color === 'REMOVE'
                ? (settings.language === 'af' ? 'Verwyder!' : 'Removed!')
                : (settings.language === 'af' ? 'Gestoor!' : 'Saved!');

            setCopyStatus(msg);
            setTimeout(() => setCopyStatus('Copy'), 2000);

            // Refresh highlights to update UI
            refreshHighlights();  // We need to re-fetch to update checked state (unchecked)
        } else {
            alert('Failed to update highlights');
        }
    };

    const AI_SHORTCUTS = [
        { cmd: '/story', desc: settings.language === 'af' ? 'Vertel my die storie van...' : 'Tell me the story of...', icon: '📖' },
        { cmd: '/explain', desc: settings.language === 'af' ? 'Verduidelik vanuit die Bybel...' : 'Explain from the Bible...', icon: '💡' },
        { cmd: '/meaning', desc: settings.language === 'af' ? 'Bybelse betekenis van...' : 'Biblical meaning of...', icon: '📚' },
        { cmd: '/who', desc: settings.language === 'af' ? 'Wie was...' : 'Who was...', icon: '👤' },
        { cmd: '/what', desc: settings.language === 'af' ? 'Wat was...' : 'What was...', icon: '❓' },
        { cmd: '/why', desc: settings.language === 'af' ? 'Waarom het...' : 'Why did...', icon: '🤔' },
        { cmd: '/teach', desc: settings.language === 'af' ? 'Wat leer die Bybel oor...' : 'What does the Bible teach...', icon: '🎓' },
        { cmd: '/compare', desc: settings.language === 'af' ? 'Vergelyk in die Bybel...' : 'Compare in the Bible...', icon: '⚖️' },
        { cmd: '/Bible Verse', desc: settings.language === 'af' ? 'Vind en kopieer verse...' : 'Find and copy verses...', icon: '📋' },
        { cmd: '/help', desc: settings.language === 'af' ? 'Wys alle kortpaaie' : 'Show all shortcuts', icon: 'ℹ️' },
    ];

    const activeSearchQuery = searchParams.get('q') || searchQuery;

    const keywordModalTitle = searchMode === 'semantic'
        ? (settings.language === 'af' ? 'Konsep-soektog' : 'Concept Search')
        : (settings.language === 'af' ? 'Presiese Soektog' : 'Exact Search');

    const t = {
        aiTitle: settings.language === 'af' ? 'Bybelsoek' : 'Bible Search',
        backToResults: settings.language === 'af' ? '⬅ Terug na Resultate' : '⬅ Back to Results',
        backToSearch: settings.language === 'af' ? '⬅ Terug na Soek' : '⬅ Back to Search',
        askQuestion: settings.language === 'af' ? 'Stel jou vraag:' : 'Ask your question:',
        aiPlaceholder: settings.language === 'af' ? 'b.v., Wat sê die Bybel oor geloof? Hoe moet Christene op lyding reageer?' : 'e.g., What does the Bible say about faith? How should Christians respond to suffering?',
        quickCommands: settings.language === 'af' ? '⚡ Vinnige Opdragte' : '⚡ Quick Commands',
        submitQuestion: settings.language === 'af' ? '💬 Stuur Vraag' : '💬 Submit Question',
        thinking: settings.language === 'af' ? '⏳ Bybelsoek dink tans...' : '⏳ Bible Search is thinking...',
        biblicalAnswer: settings.language === 'af' ? '📚 Bybelse Antwoord:' : '📚 Biblical Answer:',
        copy: settings.language === 'af' ? 'Kopieer' : 'Copy',
        copyConversation: settings.language === 'af' ? 'Kopieer hele gesprek' : 'Copy full conversation',
        versesInChat: (count) => settings.language === 'af'
            ? `📖 Verse in hierdie gesprek (${count})`
            : `📖 Verses in this chat (${count})`,
        autoHighlightNote: settings.language === 'af'
            ? 'Nuwe verse word outomaties in ligpers gemerk as hulle nog nie gemerk is nie.'
            : 'New verses are auto-highlighted in light purple if not already highlighted.',
        copied: settings.language === 'af' ? 'Gekopieer!' : 'Copied!',
        expand: settings.language === 'af' ? '⤢ Brei uit' : '⤢ Expand',
        collapse: settings.language === 'af' ? '✕ Maak toe' : '✕ Close',
        questionsRemaining: (rem, total) => settings.language === 'af'
            ? `📈 ${rem} vrae oor vandag (gebaseer op ${total} daaglikse limiet)`
            : `📈 ${rem} questions remaining today (based on ${total} daily limit)`,
        aiDisclaimer: settings.language === 'af'
            ? 'Bybelsoek-antwoorde is gebaseer op soekresultate en bybelse teks.'
            : 'Bible Search responses are based on search results and biblical text.',
        prevQuestions: (count) => settings.language === 'af'
            ? `📜 Vorige Vrae (${count})`
            : `📜 Previous Questions (${count})`,
        view: settings.language === 'af' ? 'Bekyk' : 'View',
        clearHistory: settings.language === 'af' ? '🗑️ Vee Geskiedenis uit' : '🗑️ Clear History',
        followUpPlaceholder: settings.language === 'af'
            ? 'Vra \'n opvolgvraag oor hierdie antwoord...'
            : 'Ask a follow-up question about this answer...',
        followUpHeading: settings.language === 'af' ? '💬 Gesels verder met Bybelsoek' : '💬 Continue the conversation with Bible Search',
        askFollowUp: settings.language === 'af' ? '➤ Stuur Opvolgvraag' : '➤ Send Follow-up',
        followUpThinking: settings.language === 'af' ? '⏳ Bybelsoek dink...' : '⏳ Bible Search is thinking...',
        youLabel: settings.language === 'af' ? 'Jy' : 'You',
        aiLabel: settings.language === 'af' ? 'Bybelsoek' : 'Bible Search',
        newConversation: settings.language === 'af' ? '＋ Nuwe Gesprek' : '＋ New Conversation'
    };

    const restoreAiSession = useCallback((openModal = false) => {
        const saved = readAiSessionSnapshot();
        if (!saved) return false;

        setAiQuestion(saved.question || '');
        setAiResponse(saved.response || null);

        if (Array.isArray(saved.conversation) && saved.conversation.length > 0) {
            setAiConversation(saved.conversation);
        } else if (saved.question && saved.response) {
            setAiConversation([
                { role: 'user', content: saved.question },
                { role: 'ai', content: saved.response },
            ]);
        }

        setIsAnswerExpanded(Boolean(saved.response && (saved.expanded ?? true)));
        if (openModal) {
            setShowAIModal(true);
        }
        return true;
    }, []);

    const navigateToAiVerseInBible = useCallback((parsed) => {
        persistAiSessionSnapshot({
            question: aiQuestion,
            response: aiResponse,
            conversation: aiConversation,
            showModal: true,
            expanded: true,
        });
        sessionStorage.setItem(AI_RETURN_KEY, '1');

        navigate('/bible', {
            state: {
                bookId: parsed.bookId,
                chapter: parsed.chapter,
                targetVerse: parsed.verses[0],
                fromSearch: true,
                fromAiSearch: true,
            },
        });
    }, [aiQuestion, aiResponse, aiConversation, navigate]);


    // Load history and AI state on mount
    useEffect(() => {
        try {
            const savedHistory = localStorage.getItem('search_history');
            if (savedHistory) {
                const parsed = JSON.parse(savedHistory);
                if (Array.isArray(parsed)) {
                    setHistory(parsed);
                }
            }
        } catch (e) {
            console.warn("History load failed", e);
        }

        try {
            const savedAIHistory = localStorage.getItem('ai_search_history');
            if (savedAIHistory) {
                const parsed = JSON.parse(savedAIHistory);
                if (Array.isArray(parsed)) {
                    setAiHistory(parsed);
                }
            }
        } catch (e) {
            console.warn("AI history load failed", e);
        }
        try {
            const saved = readAiSessionSnapshot();
            if (saved) {
                setAiQuestion(saved.question || '');
                setAiResponse(saved.response || null);
                if (Array.isArray(saved.conversation) && saved.conversation.length > 0) {
                    setAiConversation(saved.conversation);
                } else if (saved.question && saved.response) {
                    setAiConversation([
                        { role: 'user', content: saved.question },
                        { role: 'ai', content: saved.response },
                    ]);
                }
                if (saved.response && saved.expanded) {
                    setIsAnswerExpanded(true);
                } else {
                    setIsAnswerExpanded(false);
                }
            }
        } catch (e) {
            console.warn("AI session restore failed", e);
        }

        const fetchUserId = async () => {
            const id = await getUserId();
            setCurrentUserId(id);
            if (id) {
                const dbHistory = await getAIHistory(id);
                setAiHistory((prev) => {
                    const merged = mergeAiHistory(prev, dbHistory);
                    localStorage.setItem('ai_search_history', JSON.stringify(merged));
                    return merged;
                });
            }
        };
        fetchUserId();

        loadQuotaInfo();
        loadBooks();

        // Auto-open tutorial for first-time searchers if needed
        const hasSeenSearchTutorial = localStorage.getItem('search_tutorial_completed');
        if (!hasSeenSearchTutorial) {
            setTimeout(() => {
                setIsTutorialMode(true);
                setIsTutorialOpen(true);
            }, 1000);
        }
    }, []);

    useEffect(() => {
        const shouldRestore = location.state?.restoreAiSearch
            || sessionStorage.getItem(AI_RETURN_KEY) === '1';
        if (!shouldRestore) return;

        sessionStorage.removeItem(AI_RETURN_KEY);
        restoreAiSession(true);

        if (location.state?.restoreAiSearch) {
            navigate(`${location.pathname}${location.search}`, { replace: true, state: {} });
        }
    }, [location.key, location.state?.restoreAiSearch, restoreAiSession, navigate, location.pathname, location.search]);

    const refreshHighlights = async () => {
        const targetResults = searchMode === 'semantic' ? semanticResults : results;
        if (targetResults.length === 0) return;

        try {
            const result = await getAllHighlights();
            if (result.success && result.highlights) {
                const highlightedRefs = new Set();
                result.highlights.forEach(h => {
                    highlightedRefs.add(`${h.book_id}-${h.chapter}-${h.verse}`);
                });

                const newSelected = new Set(selectedVerses);

                targetResults.forEach(v => {
                    if (highlightedRefs.has(`${v.books.id}-${v.chapter}-${v.verse}`)) {
                        const key = `${v.books.id}-${v.chapter}-${v.verse}-${v.version}`;
                        newSelected.add(key);
                    } else if (isSelectMode) {
                        // Crucial: If we are refreshing, we should UNCHECK verses that are no longer highlighted
                        // ONLY IF they were selected purely because they were highlighted?
                        // Or should we just sync state strictly?
                        // User request: "as soon as they click mark or remove mark that the checkbox can be updated immediately"
                        // So if I just REMOVED a highlight, I expect the box to UNCHECK.
                        const key = `${v.books.id}-${v.chapter}-${v.verse}-${v.version}`;
                        // To be safe, let's just re-evaluate "highlighted status" vs "manual selection".
                        // Actually, the current logic only ADDS. It doesn't REMOVE.
                        // To support "unmark -> uncheck", we need to check if it's NO LONGER in highlightedRefs.
                        // But wait, manual selection is also a thing.
                        // If I manually selected it to highlighting it, and then highlighted it, it ends up highlighted.
                        // If I manually selected it to remove highlight, and remove it, it is no longer highlighted.
                        // Should it stay selected? No, probably not.
                        // If I just finished a bulk action, I clear selection anyway (lines 111-113).
                        // So `selectedVerses` is cleared to empty Set.
                        // Then `loadExistingHighlights` (or `refreshHighlights`) runs.
                        // It should populate `selectedVerses` ONLY with verses that are currently highlighted.
                    }
                });

                // Since we clear selections on success, this logic serves to RE-populate based on DB state.
                if (newSelected.size > 0) {
                    setSelectedVerses(newSelected);
                    // Only Force Select Mode if we actually have selections?
                    // Actually, if we have highlighted verses, we might NOT want to force "Select Mode" visually 
                    // if it changes the UI too much? 
                    // But the user accepted the "pre-check" logic previously.
                    setIsSelectMode(true);
                } else {
                    // If nothing is highlighted effectively, we might want to turn off select mode?
                    // Only if we just cleared it.
                }
            }
        } catch (e) {
            console.error("Error refreshing highlights", e);
        }
    };

    // Effect to check verses when results change
    useEffect(() => {
        refreshHighlights();
    }, [results, semanticResults]); // Run when results update

    // Persist AI State whenever it changes
    useEffect(() => {
        if (aiQuestion || aiResponse || showAIModal || aiConversation.length > 0) {
            persistAiSessionSnapshot({
                question: aiQuestion,
                response: aiResponse,
                conversation: aiConversation,
                showModal: showAIModal,
                expanded: isAnswerExpanded,
            });
        }
    }, [aiQuestion, aiResponse, showAIModal, isAnswerExpanded, aiConversation]);

    useEffect(() => {
        if (!allBooks.length || aiConversation.length === 0) {
            setAiChatVerseRefs([]);
            return;
        }

        const refs = extractVerseReferencesFromConversation(aiConversation, allBooks);
        setAiChatVerseRefs(refs);

        const verseList = referencesToHighlightVerses(refs).filter((item) => {
            const key = `${item.bookId}-${item.chapter}-${item.verse}`;
            return !aiHighlightedVersesRef.current.has(key);
        });

        if (verseList.length === 0) return;

        saveHighlightsIfMissing(verseList, AI_SEARCH_HIGHLIGHT_COLOR, settings.language === 'af' ? 'Bybelsoek' : 'Bible Search')
            .then((result) => {
                verseList.forEach((item) => {
                    aiHighlightedVersesRef.current.add(`${item.bookId}-${item.chapter}-${item.verse}`);
                });
                if (result.success && result.added > 0) {
                    window.dispatchEvent(new CustomEvent('bible-highlights-changed'));
                }
            })
            .catch((err) => console.warn('AI verse auto-highlight failed', err));
    }, [aiConversation, allBooks, settings.language]);

    // Hide the mobile bottom nav while a full-screen search overlay is open.
    useEffect(() => {
        if (showAIModal || showKeywordModal) {
            document.body.classList.add('ai-modal-open');
        } else {
            document.body.classList.remove('ai-modal-open');
        }
        return () => document.body.classList.remove('ai-modal-open');
    }, [showAIModal, showKeywordModal]);

    const loadBooks = async () => {
        const result = await getBooks();
        if (result.success) {
            // Flatten the grouped structure if getBooks returns groups, 
            // or just take the flat list if available. 
            // Checking bibleService: it returns { oldTestament, newTestament, all }
            setAllBooks(result.data.all || []);
        }
    };

    const addToHistory = (query, mode = 'exact') => {
        if (!query || query.trim() === '') return;
        const item = { query: query.trim(), mode };
        const newHistory = [item, ...history.filter(h => {
            const hQuery = typeof h === 'string' ? h : h.query;
            return hQuery !== query.trim();
        })].slice(0, 30);
        setHistory(newHistory);
        localStorage.setItem('search_history', JSON.stringify(newHistory));
    };

    const handleHistoryItemDelete = (termToDelete) => {
        const queryToDelete = typeof termToDelete === 'string' ? termToDelete : termToDelete.query;
        if (!window.confirm(`Delete "${queryToDelete}" from history?`)) return;

        const newHistory = history.filter(h => {
            const hQuery = typeof h === 'string' ? h : h.query;
            return hQuery !== queryToDelete;
        });
        setHistory(newHistory);
        localStorage.setItem('search_history', JSON.stringify(newHistory));
    };
    // Auto-search on mount or param change
    useEffect(() => {
        const query = searchParams.get('q');
        const ver = searchParams.get('version');
        const test = searchParams.get('testament');

        if (query) {
            // Only sync URL to input if we AREN'T currently triggering a search manually
            if (!isSearchingRef.current) {
                setSearchQuery(query);
            }
            isSearchingRef.current = false; // Reset for next sync (e.g. back button)

            if (ver) setSearchVersion(ver);
            if (test) setSearchTestament(test);

            const mode = searchParams.get('mode') || 'exact';
            setSearchMode(mode);

            // Check session cache first for instant "back" navigation
            try {
                const cached = sessionStorage.getItem('bible_search_cache');
                if (cached) {
                    const { query: cachedQuery, version: cachedVer, testament: cachedTest, mode: cachedMode, data, timestamp } = JSON.parse(cached);
                    // Use cache only if query, version, testament AND mode match
                    const currentVer = ver || 'all';
                    const currentTest = test || 'all';
                    const currentMode = mode || 'exact';

                    if (cachedQuery === query &&
                        cachedVer === currentVer &&
                        cachedTest === currentTest &&
                        cachedMode === currentMode &&
                        data &&
                        (Date.now() - timestamp < 3600000)) {

                        if (currentMode === 'semantic') {
                            setSemanticResults(data.results || data); // Support old cache format just in case
                            setSemanticSummary(data.summary || '');
                            setResults([]);
                        } else {
                            setResults(data);
                            setSemanticResults([]);
                            setSemanticSummary('');
                        }
                        setHasSearched(true);
                        setLoading(false);
                        setShowMobileResults(true); // Switch to results view
                        return;
                    }
                }
            } catch (e) {
                console.warn("Cache read error", e);
            }

            performSearch(query, ver || 'all', test || 'all', mode);
        }
    }, [searchParams]);

    const performSearch = async (query, versionId, testament, mode = 'exact') => {
        if (!query.trim()) return;

        // Jump to results immediately (especially for slow AI searches)
        setShowMobileResults(true);
        setLoading(true);
        setHasSearched(true);
        setResults([]);
        setSemanticResults([]);
        setSemanticSummary('');

        addToHistory(query.trim(), mode);

        if (mode === 'semantic') {
            console.log("🚀 Starting Semantic Search for:", query);

            // --- REGISTRATION GATING ---
            const uid = currentUserId || await getUserId();
            if (uid && uid.startsWith('user_')) {
                const promptMsg = settings.language === 'af'
                    ? 'Om Konsep-soektog te gebruik, moet jy \'n gratis rekening skep!\n\nRekeninge is GRATIS en sluit beperkte Bybelsoek-vrae in. Bybel lees, merk en soek bly GRATIS vir altyd.\n\nWil jy nou jou gratis rekening skep?'
                    : 'To use Concept Search, you need to create a free account!\n\nCreating an account is FREE and includes limited Bible Search requests. Bible reading, highlighting, and exact search are FREE for life.\n\nWould you like to create your free account now?';

                if (window.confirm(promptMsg)) {
                    navigate('/auth');
                }
                setLoading(false);
                return;
            }

            const { performSemanticSearch } = await import('../services/aiService');
            const aiResult = await performSemanticSearch(uid, query.trim(), versionId, testament, settings.language);

            console.log("🤖 AI raw result:", aiResult);

            if (aiResult.success) {
                const resultsToResolve = aiResult.data.results || [];
                const summary = aiResult.data.summary || '';

                // Now resolve references to actual verses
                const resolvedVerses = [];
                for (const item of resultsToResolve) {
                    console.log(`🔎 Resolving: ${item.ref}`);
                    // Use active version as default if "all" is selected
                    const defaultVer = currentVersion?.id || 'KJV';
                    const verseResult = await getVerseByReference(item.ref, versionId === 'all' ? defaultVer : versionId);
                    if (verseResult.success) {
                        resolvedVerses.push({
                            ...verseResult.data,
                            semanticReason: item.reason
                        });
                    } else {
                        console.warn(`❌ Failed to resolve verse: ${item.ref}`, verseResult.error);
                    }
                }

                console.log(`✅ Final resolved verses count: ${resolvedVerses.length}`);
                setSemanticResults(resolvedVerses);
                setSemanticSummary(summary);
                setResults([]);
                setShowMobileResults(true); // Switch to results view

                // Cache successful results
                try {
                    sessionStorage.setItem('bible_search_cache', JSON.stringify({
                        query: query.trim(),
                        version: versionId,
                        testament: testament,
                        mode: mode,
                        data: {
                            results: resolvedVerses,
                            summary: summary
                        },
                        timestamp: Date.now()
                    }));
                } catch (e) {
                    console.warn("Cache write error", e);
                }
            } else {
                setSemanticResults([]);
                setSemanticSummary('');
                console.error("❌ Semantic search failed:", aiResult.error);
                setShowMobileResults(true); // Show empty state
            }
        } else {
            const result = await searchVerses(query.trim(), versionId, testament);

            if (result.success) {
                setResults(result.data);
                setSemanticResults([]);
                setSemanticSummary('');
                setShowMobileResults(true); // Switch to results view
                // Cache successful results
                try {
                    sessionStorage.setItem('bible_search_cache', JSON.stringify({
                        query: query.trim(),
                        version: versionId,
                        testament: testament,
                        mode: mode,
                        data: result.data,
                        timestamp: Date.now()
                    }));
                } catch (e) {
                    console.warn("Cache write error", e);
                }
            } else {
                setResults([]);
                setShowMobileResults(true); // Show empty state
            }
        }

        setLoading(false);
    };

    const handleCopyAllSemantic = () => {
        if (!semanticSummary && semanticResults.length === 0) return;

        let text = "";
        if (settings.language === 'af') {
            text += `BYBELSE NADINKE 🕊️\n"${activeSearchQuery}"\n\n${semanticSummary}\n\nRELEVANTE VERSE:\n`;
        } else {
            text += `BIBLICAL REFLECTION 🕊️\n"${activeSearchQuery}"\n\n${semanticSummary}\n\nRELEVANT VERSES:\n`;
        }

        semanticResults.forEach(v => {
            text += `\n[${v.version}] ${getLocalizedBookName(v.books.name_full, v.version || settings.language)} ${v.chapter}:${v.verse}\n${v.text}\n💡 ${v.semanticReason}\n`;
        });

        copyToClipboard(text).then(success => {
            if (success) {
                setCopyStatus(settings.language === 'af' ? 'Gekopieer!' : 'Copied!');
                setTimeout(() => setCopyStatus('Copy'), 2000);
            }
        });
    };

    const handleSearch = (e) => {
        e.preventDefault();
        if (!searchQuery.trim()) return;

        isSearchingRef.current = true;
        setSearchParams({ q: searchQuery.trim(), version: searchVersion, testament: searchTestament, mode: searchMode });
        setShowHistory(false);
        setShowKeywordModal(false);
        setShowMainShortcutMenu(false);
    };

    const handleOpenKeywordSearch = () => {
        setShowKeywordModal(true);
        setShowMainShortcutMenu(false);
    };

    const handleCloseKeywordModal = useCallback(() => {
        setShowKeywordModal(false);
        setShowHistory(false);
        setShowMainShortcutMenu(false);
    }, []);

    const highlightText = (text, query) => {
        if (!query) return text;
        const terms = query.split(',').map(t => t.trim()).filter(t => t.length > 0);
        if (terms.length === 0) return text;

        // Escape terms for regex and join with |
        const escapedTerms = terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        const parts = text.split(new RegExp(`(${escapedTerms})`, 'gi'));

        return parts.map((part, index) => {
            const isMatch = terms.some(t => t.toLowerCase() === part.toLowerCase());
            return isMatch ?
                <mark key={index} className="highlight">{part}</mark> :
                part;
        });
    };

    const handleFilterChange = (key, value) => {
        // Update local state
        if (key === 'version') setSearchVersion(value);
        if (key === 'testament') setSearchTestament(value);
        if (key === 'mode') {
            setSearchMode(value);
            return; // DO NOT trigger search immediately for mode changes
        }

        // Update URL to trigger search (for version and testament)
        const newParams = { q: searchQuery, version: searchVersion, testament: searchTestament, mode: searchMode };
        newParams[key] = value;

        isSearchingRef.current = true;
        setSearchParams(newParams);

        // If we have a query, jump to results screen immediately on mobile
        if (searchQuery.trim()) {
            setShowMobileResults(true);
        }

        setShowHistory(false);
    };

    const loadQuotaInfo = async () => {
        const uid = currentUserId || await getUserId();
        const info = await getUserRemainingQuota(uid);
        setQuotaInfo(info);
    };

    const toggleHistory = () => {
        setShowHistory(!showHistory);
    };

    const clearHistory = () => {
        setHistory([]);
        localStorage.removeItem('search_history');
        setShowHistory(false);
    };

    const resetAiVerseTracking = () => {
        setAiChatVerseRefs([]);
        aiHighlightedVersesRef.current = new Set();
    };

    useBackButton(showKeywordModal, handleCloseKeywordModal);

    const handleAskAI = () => {
        setShowAIModal(true);
        setAiResponse(null);
        setAiConversation([]);
        setFollowUpQuestion('');
        setIsAnswerExpanded(false); // Reset expanded mode for new questions
        resetAiVerseTracking();
    };

    const startNewConversation = () => {
        setAiConversation([]);
        setAiResponse(null);
        setAiQuestion('');
        setFollowUpQuestion('');
        setIsAnswerExpanded(false);
        resetAiVerseTracking();
    };

    // Close on Android back button
    const handleBackCloseAI = useCallback(() => {
        if (showAIModal) {
            sessionStorage.removeItem(AI_RETURN_KEY);
            setShowAIModal(false);
        }
    }, [showAIModal]);
    useBackButton(showAIModal, handleBackCloseAI);

    const handleBackCloseHistory = useCallback(() => {
        if (showHistory) setShowHistory(false);
    }, [showHistory]);
    useBackButton(showHistory, handleBackCloseHistory);

    const handleBackCloseHelp = useCallback(() => {
        if (showHelpModal) setShowHelpModal(false);
    }, [showHelpModal]);
    useBackButton(showHelpModal, handleBackCloseHelp);

    const handleBackCloseColorPicker = useCallback(() => {
        if (showColorPicker) setShowColorPicker(false);
    }, [showColorPicker]);
    useBackButton(showColorPicker, handleBackCloseColorPicker);

    const handleBackCloseMobileResults = useCallback(() => {
        if (showMobileResults) setShowMobileResults(false);
    }, [showMobileResults]);
    // Only intercept mobile results back button if we are NOT on the main Bible page
    // and if there are results showing.
    useBackButton(showMobileResults && hasSearched, handleBackCloseMobileResults);

    const submitAIQuestion = async () => {
        if (!aiQuestion.trim()) return;

        // --- REGISTRATION GATING ---
        // Check if user is anonymous/guest
        const uid = currentUserId || await getUserId();
        if (uid && uid.startsWith('user_')) {
            const promptMsg = settings.language === 'af'
                ? 'Om Bybelsoek-kenmerke te gebruik, moet jy \'n gratis rekening skep!\n\nRekeninge is GRATIS en sluit beperkte Bybelsoek-vrae in. Bybel lees, merk en soek bly GRATIS vir altyd.\n\nWil jy nou jou gratis rekening skep?'
                : 'To use Bible Search features, you need to create a free account!\n\nCreating an account is FREE and includes limited Bible Search requests. Bible reading, highlighting, and exact search are FREE for life.\n\nWould you like to create your free account now?';

            if (window.confirm(promptMsg)) {
                navigate('/auth');
            }
            return;
        }

        setAiLoading(true);
        setAiResponse(null);
        setAiConversation([]);
        setFollowUpQuestion('');
        resetAiVerseTracking();

        // Process shortcuts like /story, /explain, /meaning
        let processedQuestion = aiQuestion.trim();

        const shortcuts = {
            '/story': 'Tell me the complete biblical story of',
            '/explain': 'Explain in detail from the Bible about',
            '/meaning': 'What is the biblical meaning of',
            '/verse': 'What does the Bible say in',
            '/who': 'Who was',
            '/what': 'What was',
            '/why': 'Why did',
            '/compare': 'Compare and contrast in the Bible:',
            '/teach': 'What does the Bible teach about',
            '/bible verse': 'Find 5 Bible verses that address the following request and return ONLY the verse references enclosed in double brackets and separated by commas (e.g. [[John 3:16]], [[Romans 5:8]]). Use modern citations. Request:'
        };

        // Handle /help command - show shortcuts without calling AI
        if (processedQuestion.toLowerCase() === '/help' || processedQuestion.toLowerCase() === '/help ') {
            setAiLoading(false);
            setAiResponse(`📚 **Bible Search Shortcut Commands**

Here are the available shortcuts to quickly ask questions:

• **/story [topic]** - Tell me the complete biblical story of...
  Example: \`/story Moses\` or \`/story David and Goliath\`

• **/explain [topic]** - Explain in detail from the Bible about...
  Example: \`/explain salvation\`

• **/meaning [word]** - What is the biblical meaning of...
  Example: \`/meaning grace\`

• **/who [person]** - Who was...
  Example: \`/who Abraham\`

• **/what [thing]** - What was...
  Example: \`/what the Passover\`

• **/why [topic]** - Why did...
  Example: \`/why Adam sin\`

• **/teach [topic]** - What does the Bible teach about...
  Example: \`/teach forgiveness\`

• **/compare [topics]** - Compare and contrast in the Bible...
  Example: \`/compare law and grace\`

• **/verse [reference]** - What does the Bible say in...
  Example: \`/verse John 3:16\`

• **/Bible Verse [topic]** - Find and copy 5 verses for a topic.
  Example: \`/Bible Verse God Love\` or \`/Bible Verse 5 verses describe God Love for Us in new Testament\`


💡 **Tip:** Just type the shortcut followed by your topic and press Bible Search!`);
            return;
        }

        const isVerseShortcut = processedQuestion.toLowerCase().startsWith('/bible verse ');

        for (const [shortcut, expansion] of Object.entries(shortcuts)) {
            if (processedQuestion.toLowerCase().startsWith(shortcut + ' ')) {
                const topic = processedQuestion.substring(shortcut.length + 1).trim();
                processedQuestion = `${expansion} ${topic}`;
                break;
            }
        }

        let contextSource = results;

        // If no results on screen, perform background search for context
        if (results.length === 0) {
            try {
                // Use the question itself as a search query to find relevant verses
                // Remove common question words to improve search
                const cleanQuery = aiQuestion
                    .replace(/^(what|who|where|when|why|how|does|is|are|can|will|should) /i, '')
                    .replace(/\?$/, '')
                    .trim();

                // If query is too short after cleaning, use original
                const searchQuery = cleanQuery.length > 3 ? cleanQuery : aiQuestion;

                const searchResult = await searchVerses(searchQuery, 'all', 'all');
                if (searchResult.success && searchResult.data.length > 0) {
                    contextSource = searchResult.data;
                }
            } catch (err) {
                console.error("Background search failed", err);
            }
        }

        // Use search results as verse context (limit to top 15 for better context)
        const verseContext = contextSource.slice(0, 15).map(v => ({
            book: v.books.name_full,
            chapter: v.chapter,
            verse: v.verse,
            text: v.text
        }));

        const currentUid = currentUserId || await getUserId();
        const result = await askBibleQuestion(currentUid, processedQuestion, verseContext, settings.language);

        setAiLoading(false);

        if (result.success) {
            setAiResponse(result.answer);
            setAiConversation([
                { role: 'user', content: aiQuestion.trim() },
                { role: 'ai', content: result.answer }
            ]);
            setFollowUpQuestion('');
            setIsVerseShortcutResponse(isVerseShortcut); // Store for manual copy button
            setIsAnswerExpanded(true); // Auto-expand for better readability

            // Auto-copy for /Bible Verse shortcut
            if (isVerseShortcut) {
                // Improved extraction: Get everything inside [[ ]] and join with commas
                const matches = result.answer.match(/\[\[(.*?)\]\]/g) || [];
                // Deduplicate references using a Set
                const uniqueRefs = [...new Set(matches.map(m => m.replace(/\[\[|\]\]/g, '').trim()))];
                const cleanRefs = uniqueRefs.join(', ');

                if (cleanRefs) {
                    copyToClipboard(cleanRefs).then(success => {
                        if (success) {
                            setCopyStatus(settings.language === 'af' ? 'Gekopieer!' : 'Copied!');
                            setTimeout(() => setCopyStatus('Copy'), 3000);
                        }
                    }).catch(err => console.warn("Auto-copy blocked", err));
                }
            }

            // Save to AI history
            const newEntry = {
                question: aiQuestion,
                answer: result.answer,
                conversation: [
                    { role: 'user', content: aiQuestion.trim() },
                    { role: 'ai', content: result.answer }
                ],
                timestamp: Date.now()
            };
            const updatedHistory = [newEntry, ...aiHistory].slice(0, 20); // Keep last 20
            setAiHistory(updatedHistory);
            localStorage.setItem('ai_search_history', JSON.stringify(updatedHistory));

            // Refresh quota
            await loadQuotaInfo();
        } else {
            if (result.quotaExceeded) {
                setAiResponse(freeMode
                    ? '🔒 Daily Limit Reached.'
                    : '🔒 Daily Limit Reached. Upgrade for Unlimited Access.');
                if (!freeMode && window.confirm(settings.language === 'af'
                    ? 'Daaglikse Bybelsoek-limiet bereik.\n\nWil jy opgradeer vir ONBEPERKTE toegang?'
                    : 'Daily Bible Search Limit Reached.\n\nWould you like to upgrade for UNLIMITED access?')) {
                    navigate('/subscription');
                }
            } else {
                setAiResponse(`❌ ${result.error}`);
            }
        }
    };

    // Send a follow-up question that continues the active AI conversation.
    const submitFollowUp = async () => {
        const trimmed = followUpQuestion.trim();
        if (!trimmed || followUpLoading) return;

        // Reuse the same guest gating as the initial question
        const uid = currentUserId || await getUserId();
        if (uid && uid.startsWith('user_')) {
            const promptMsg = settings.language === 'af'
                ? 'Om Bybelsoek-kenmerke te gebruik, moet jy \'n gratis rekening skep!\n\nRekeninge is GRATIS en sluit beperkte Bybelsoek-vrae in. Bybel lees, merk en soek bly GRATIS vir altyd.\n\nWil jy nou jou gratis rekening skep?'
                : 'To use Bible Search features, you need to create a free account!\n\nCreating an account is FREE and includes limited Bible Search requests. Bible reading, highlighting, and exact search are FREE for life.\n\nWould you like to create your free account now?';
            if (window.confirm(promptMsg)) navigate('/auth');
            return;
        }

        // Snapshot current conversation, then optimistically append the user's question
        const priorConversation = aiConversation;
        const conversationWithUser = [...priorConversation, { role: 'user', content: trimmed }];
        setAiConversation(conversationWithUser);
        setFollowUpQuestion('');
        setFollowUpLoading(true);

        // Use the verses still on screen (if any) as additional grounding for the model
        const verseContext = (results || []).slice(0, 15).map(v => ({
            book: v.books?.name_full,
            chapter: v.chapter,
            verse: v.verse,
            text: v.text
        }));

        const result = await askBibleQuestion(
            uid,
            trimmed,
            verseContext,
            settings.language,
            priorConversation
        );

        setFollowUpLoading(false);

        if (result.success) {
            const finalConversation = [...conversationWithUser, { role: 'ai', content: result.answer }];
            setAiConversation(finalConversation);
            setAiResponse(result.answer); // Keep latest answer in legacy state (for copy / share)
            setIsVerseShortcutResponse(false);

            // Update the matching history entry with the full conversation
            setAiHistory(prev => {
                const rootQuestion = priorConversation.find(turn => turn.role === 'user')?.content || aiQuestion;
                const idx = prev.findIndex(entry => entry.question === rootQuestion);
                const baseEntry = idx >= 0
                    ? prev[idx]
                    : { question: rootQuestion, answer: '', conversation: [], timestamp: Date.now() };
                const updatedEntry = {
                    ...baseEntry,
                    conversation: finalConversation,
                    answer: result.answer,
                    timestamp: Date.now(),
                };
                const rest = idx >= 0 ? prev.filter((_, i) => i !== idx) : prev;
                const updated = [updatedEntry, ...rest].slice(0, 20);
                localStorage.setItem('ai_search_history', JSON.stringify(updated));
                return updated;
            });

            await loadQuotaInfo();
        } else {
            const errorText = result.quotaExceeded
                ? (freeMode ? '🔒 Daily Limit Reached.' : '🔒 Daily Limit Reached. Upgrade for Unlimited Access.')
                : `❌ ${result.error}`;
            setAiConversation([...conversationWithUser, { role: 'ai', content: errorText }]);
            if (result.quotaExceeded && !freeMode) {
                if (window.confirm(settings.language === 'af'
                    ? 'Daaglikse Bybelsoek-limiet bereik.\n\nWil jy opgradeer vir ONBEPERKTE toegang?'
                    : 'Daily Bible Search Limit Reached.\n\nWould you like to upgrade for UNLIMITED access?')) {
                    navigate('/subscription');
                }
            }
        }
    };

    const handleAiResponseCopy = () => {
        let textToCopy = '';

        if (isVerseShortcutResponse && aiResponse) {
            const matches = aiResponse.match(/\[\[(.*?)\]\]/g) || [];
            if (matches.length > 0) {
                const uniqueRefs = [...new Set(matches.map(m => m.replace(/\[\[|\]\]/g, '').trim()))];
                textToCopy = uniqueRefs.join(', ');
            } else {
                textToCopy = stripAiCitationMarkers(aiResponse);
            }
        } else if (aiConversation.length > 0) {
            textToCopy = formatConversationForCopy(aiConversation, {
                you: t.youLabel,
                ai: t.aiLabel,
            });
        } else if (aiResponse) {
            textToCopy = stripAiCitationMarkers(aiResponse);
        }

        if (!textToCopy) return;

        copyToClipboard(textToCopy).then(success => {
            if (success) {
                setCopyStatus(settings.language === 'af' ? 'Gekopieer!' : 'Copied!');
                setTimeout(() => setCopyStatus('Copy'), 2000);
            }
        });
    };



    const handleCitationClick = (citation) => {
        try {
            const parsed = parseSingleCitation(citation, allBooks);
            if (!parsed) {
                console.warn(`Could not parse citation: ${citation}`);
                return;
            }

            navigateToAiVerseInBible(parsed);
        } catch (e) {
            console.error('Error parsing citation', e);
        }
    };

    const renderPlainTextWithVerseLinks = (text, keyPrefix = 'plain') => {
        const segments = splitTextWithVerseLinks(text, allBooks);
        return segments.map((segment, index) => {
            if (segment.type === 'ref') {
                return (
                    <button
                        key={`${keyPrefix}-ref-${index}`}
                        className="citation-link"
                        onClick={() => handleCitationClick(segment.content)}
                        title="Read this verse"
                    >
                        📖 {segment.content}
                    </button>
                );
            }
            return <span key={`${keyPrefix}-text-${index}`}>{segment.content}</span>;
        });
    };

    // Parse AI text to replace [[Book Chapter:Verse]] with links
    // Handles multiple verses like [[2 Samuel 8:10, 8:8]]
    const formatAIResponse = (text) => {
        if (!text) return null;

        const parts = text.split(/(\[\[.*?\]\])/g);

        return parts.map((part, index) => {
            if (part.startsWith('[[') && part.endsWith(']]')) {
                const content = part.slice(2, -2);

                if (content.includes(',')) {
                    const refs = content.split(',').map(r => r.trim());
                    const firstRef = refs[0];
                    const lastSpaceIdx = firstRef.lastIndexOf(' ');
                    const bookPart = lastSpaceIdx !== -1 ? firstRef.substring(0, lastSpaceIdx) : '';

                    return refs.map((ref, refIdx) => {
                        let fullRef = ref;
                        if (!ref.includes(' ') && bookPart) {
                            fullRef = `${bookPart} ${ref}`;
                        }

                        return (
                            <button
                                key={`${index}-${refIdx}`}
                                className="citation-link"
                                onClick={() => handleCitationClick(fullRef)}
                                title="Read this verse"
                            >
                                📖 {fullRef}
                            </button>
                        );
                    });
                }

                return (
                    <button
                        key={index}
                        className="citation-link"
                        onClick={() => handleCitationClick(content)}
                        title="Read this verse"
                    >
                        📖 {content}
                    </button>
                );
            }

            return renderPlainTextWithVerseLinks(part, `part-${index}`);
        });
    };

    const renderGroupedVersionOptions = () => {
        const groups = {
            English: [],
            Afrikaans: [],
            Xhosa: [],
        };

        versions.forEach((v) => {
            const lang = (v.language || '').toLowerCase();
            if (lang.startsWith('af')) groups.Afrikaans.push(v);
            else if (lang.startsWith('xh')) groups.Xhosa.push(v);
            else groups.English.push(v);
        });

        return Object.entries(groups).map(([lang, groupVersions]) => {
            if (groupVersions.length === 0) return null;
            return (
                <optgroup key={lang} label={lang}>
                    {groupVersions.map((v) => (
                        <option key={v.id} value={v.id}>
                            {v.abbreviation} - {v.name}
                        </option>
                    ))}
                </optgroup>
            );
        });
    };

    const keywordSearchFilters = (
        <>
            <div className="mode-toggle keyword-modal-mode" id="tutorial-search-mode">
                <div className={`mode-slider ${searchMode}`}></div>
                <button
                    className={`mode-btn ${searchMode === 'exact' ? 'active' : ''}`}
                    onClick={() => handleFilterChange('mode', 'exact')}
                    type="button"
                >
                    {settings.language === 'af' ? 'Presiese Soektog' : 'Exact Match'}
                </button>
                <button
                    className={`mode-btn ${searchMode === 'semantic' ? 'active' : ''}`}
                    onClick={() => handleFilterChange('mode', 'semantic')}
                    type="button"
                >
                    {settings.language === 'af' ? <>Konsep-soektog <AIIcon className="inline-icon" /></> : <>Concept Search <AIIcon className="inline-icon" /></>}
                </button>
            </div>
            <div className="keyword-modal-filters">
                <label className="filter-label">
                    <span>Version:</span>
                    <select
                        className="version-filter select"
                        id="tutorial-versions"
                        value={searchVersion}
                        onChange={(e) => handleFilterChange('version', e.target.value)}
                    >
                        <option value="all">All Versions</option>
                        {renderGroupedVersionOptions()}
                    </select>
                </label>
                <label className="filter-label">
                    <span>Testament:</span>
                    <select
                        className="version-filter select"
                        id="tutorial-testaments"
                        value={searchTestament}
                        onChange={(e) => handleFilterChange('testament', e.target.value)}
                    >
                        <option value="all">Both Testaments</option>
                        <option value="OT">Old Testament</option>
                        <option value="NT">New Testament</option>
                    </select>
                </label>
            </div>
        </>
    );

    return (
        <div className={`search-page ${showMobileResults ? 'mobile-results-open' : ''}`}>
            <div className="search-header">
                <div className="search-home-inner">
                <div className="header-top-row">
                    {showMobileResults ? (
                        <button
                            className="back-to-search-btn"
                            onClick={() => setShowMobileResults(false)}
                        >
                            ⬅ Back to Search
                        </button>
                    ) : (
                        <div className="header-left-content">
                            <h1 className="search-title">Search the Bible</h1>
                            {/* Tutorial Mode Toggle */}
                            <label className="tutorial-toggle-label">
                                <input
                                    type="checkbox"
                                    checked={isTutorialMode}
                                    onChange={(e) => {
                                        const active = e.target.checked;
                                        setIsTutorialMode(active);
                                        setIsTutorialOpen(active);
                                        if (active) {
                                            setTutorialStepIdx(0);
                                        } else {
                                            // User manually turned it off -> Mark as seen so it doesn't pop up again
                                            localStorage.setItem('search_tutorial_completed', 'true');
                                        }
                                    }}
                                />
                                {settings.language === 'af' ? 'Handleiding-modus' : 'Tutorial Mode'}
                            </label>
                            {/* Show "View Results" if we have results but are in search mode (mobile) */}
                            {((results.length > 0 || semanticResults.length > 0) || hasSearched) && (
                                <button
                                    className="view-results-btn"
                                    onClick={() => setShowMobileResults(true)}
                                    title="Back to Results"
                                >
                                    👀 View Results
                                </button>
                            )}
                        </div>
                    )}
                    <button
                        className="info-btn"
                        onClick={() => setShowHelpModal(true)}
                        title="Help & Info"
                    >
                        ℹ️
                    </button>
                </div>

                {/* Subscriber promo: guests + free users only (no flash while profile loads) */}
                {shouldShowSubscriptionPromo({ user, profile, profileLoading, freeMode }) && (
                    <button
                        className="subscriber-promo-btn"
                        onClick={() => navigate('/subscription')}
                        style={{ marginBottom: '15px' }}
                    >
                        {settings.language === 'af' ? "Teken In" : "Subscribe"}
                    </button>
                )}

                <div className="search-home-card" id="tutorial-search-input">
                    <p className="search-launcher-hint">
                        {settings.language === 'af'
                            ? 'Kies hoe jy wil soek. Elke opsie open ’n volskerm-bladsy waar jy jou vraag intik.'
                            : 'Choose how you want to search. Each option opens a focused page where you type your question.'}
                    </p>
                    <div className="search-action-cards">
                        <button
                            type="button"
                            className="search-action-card search-action-card-keyword"
                            id="tutorial-search-btn"
                            onClick={handleOpenKeywordSearch}
                        >
                            <span className="search-action-card-icon" aria-hidden>
                                {searchMode === 'semantic' ? '🪄' : '🔍'}
                            </span>
                            <span className="search-action-card-body">
                                <span className="search-action-card-title">
                                    {searchMode === 'semantic'
                                        ? (settings.language === 'af' ? 'Konsep-soektog' : 'Concept Search')
                                        : (settings.language === 'af' ? 'Presiese Soektog' : 'Exact Search')}
                                </span>
                                <span className="search-action-card-desc">
                                    {searchMode === 'semantic'
                                        ? (settings.language === 'af'
                                            ? 'Temas en idees — soek volgens betekenis, nie net woorde nie.'
                                            : 'Themes and ideas — search by meaning, not just keywords.')
                                        : (settings.language === 'af'
                                            ? 'Spesifieke woorde of frases in die Bybel.'
                                            : 'Specific words or phrases in the Bible.')}
                                </span>
                            </span>
                        </button>
                        <button
                            type="button"
                            className="search-action-card search-action-card-ai ai-btn"
                            id="tutorial-ai-research"
                            onClick={handleAskAI}
                            disabled={quotaInfo.remaining <= 0}
                        >
                            <span className="search-action-card-icon" aria-hidden>
                                <AIIcon className="inline-icon" />
                            </span>
                            <span className="search-action-card-body">
                                <span className="search-action-card-title">
                                    {settings.language === 'af' ? 'Bybelsoek' : 'Bible Search'}
                                </span>
                                <span className="search-action-card-desc">
                                    {settings.language === 'af'
                                        ? 'Vra ’n vraag en kry ’n Bybel-georiënteerde antwoord met verwysings.'
                                        : 'Ask a question and get a Bible-centred answer with references.'}
                                </span>
                            </span>
                        </button>
                    </div>

                    <div className="search-filters search-filters-home" id="tutorial-filters">
                        <p className="search-mode-label">
                            {settings.language === 'af' ? 'Verstek vir woorde-soektog' : 'Default for word search'}
                        </p>
                        <div className="mode-toggle mode-toggle-compact" id="tutorial-search-mode-home">
                            <div className={`mode-slider ${searchMode}`}></div>
                            <button
                                className={`mode-btn ${searchMode === 'exact' ? 'active' : ''}`}
                                onClick={() => handleFilterChange('mode', 'exact')}
                                type="button"
                            >
                                {settings.language === 'af' ? 'Presiese Soektog' : 'Exact Match'}
                            </button>
                            <button
                                className={`mode-btn ${searchMode === 'semantic' ? 'active' : ''}`}
                                onClick={() => handleFilterChange('mode', 'semantic')}
                                type="button"
                            >
                                {settings.language === 'af' ? <>Konsep-soektog <AIIcon className="inline-icon" /></> : <>Concept Search <AIIcon className="inline-icon" /></>}
                            </button>
                        </div>
                    </div>
                </div>
                </div>
            </div>

            {/* Elevated Recent History Bar */}
            {
                history.length > 0 && (
                    <div className="recent-history-bar-container" id="tutorial-recent-chips">
                        <div className="history-bar-header">
                            <span className="history-label">{settings.language === 'af' ? 'Onlangse' : 'Recent'}</span>
                            <button
                                className={`history-manage-btn ${isHistoryEditMode ? 'active' : ''}`}
                                onClick={() => setIsHistoryEditMode(!isHistoryEditMode)}
                            >
                                {isHistoryEditMode
                                    ? (settings.language === 'af' ? 'Klaar' : 'Done')
                                    : (settings.language === 'af' ? 'Bestuur' : 'Manage')}
                            </button>
                        </div>
                        <div className={`recent-history-bar ${isHistoryEditMode ? 'edit-mode' : ''}`}>
                            {history.map((term, i) => {
                                const query = term && typeof term === 'object' ? term.query : (typeof term === 'string' ? term : '');
                                const mode = term && typeof term === 'object' ? term.mode : 'exact';
                                if (!query) return null;
                                return (
                                    <button
                                        key={`${i}-${query}`}
                                        className={`history-chip ${mode === 'semantic' ? 'semantic' : ''} ${isHistoryEditMode ? 'deletable' : ''}`}
                                        style={{ '--i': i }}
                                        onClick={() => {
                                            if (isHistoryEditMode) {
                                                handleHistoryItemDelete(term);
                                            } else {
                                                // Clear input as requested by user
                                                setSearchQuery('');
                                                setSearchMode(mode);
                                                setSearchParams({ q: query, version: searchVersion, testament: searchTestament, mode: mode });
                                            }
                                        }}
                                    >
                                        <span className="chip-icon">{mode === 'semantic' ? <AIIcon className="inline-icon mini" /> : '🔍'}</span>
                                        {query}
                                        {isHistoryEditMode && <span className="delete-chip-icon">✕</span>}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )
            }

            <div className="search-results" id="tutorial-results-area">
                {loading ? (
                    <div className="loading-state">
                        <div className="loading-spinner"></div>
                        <p>{settings.language === 'af' ? 'Besig om te soek...' : 'Searching...'}</p>
                    </div>
                ) : hasSearched ? (
                    (results.length > 0 || semanticResults.length > 0) ? (
                        <>
                            <div className="results-header">
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <p className="results-count">
                                        {settings.language === 'af'
                                            ? `${results.length || semanticResults.length} vers${(results.length || semanticResults.length) !== 1 ? 'e' : ''} gevind`
                                            : `Found ${results.length || semanticResults.length} verse${(results.length || semanticResults.length) !== 1 ? 's' : ''} `
                                        }
                                    </p>
                                    {/* Tutorial Mode Toggle in Results */}
                                    <label className="tutorial-toggle-label" style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                                        <input
                                            type="checkbox"
                                            checked={isTutorialMode}
                                            onChange={(e) => {
                                                const active = e.target.checked;
                                                setIsTutorialMode(active);
                                                setIsTutorialOpen(active);
                                                if (active) setTutorialStepIdx(12); // Start at results area step
                                            }}
                                        />
                                        {settings.language === 'af' ? 'Handleiding-modus' : 'Tutorial Mode'}
                                    </label>
                                </div>
                                <div className="results-header-actions">
                                    {searchMode === 'semantic' && (semanticSummary || semanticResults.length > 0) && (
                                        <button
                                            className="copy-all-btn btn-secondary"
                                            onClick={handleCopyAllSemantic}
                                        >
                                            {copyStatus === 'Copy' ? (settings.language === 'af' ? '📋 Kopieer Alles' : '📋 Copy All') : `✅ ${copyStatus} `}
                                        </button>
                                    )}
                                    <button
                                        className="ai-research-btn btn-primary"
                                        onClick={handleAskAI}
                                        disabled={quotaInfo.remaining <= 0}
                                    >
                                        🤖 {settings.language === 'af' ? 'Bybelsoek' : 'Bible Search'} ({quotaInfo.remaining} {settings.language === 'af' ? 'oor' : 'left'})
                                    </button>
                                </div>
                            </div>

                            {/* Bulk Action Bar */}
                            {(results.length > 0 || semanticResults.length > 0) && (
                                <div className="bulk-action-bar">
                                    <label className="select-all-label" id="tutorial-select-all">
                                        <input
                                            type="checkbox"
                                            className="select-all-checkbox"
                                            checked={selectedVerses.size > 0 && selectedVerses.size === (searchMode === 'semantic' ? semanticResults.length : results.length)}
                                            onChange={handleSelectAll}
                                        />
                                        <span>{settings.language === 'af' ? 'Kies Alles' : 'Select All'} ({selectedVerses.size})</span>
                                    </label>

                                    <button
                                        className="bulk-highlight-btn"
                                        id="tutorial-bulk-highlight"
                                        onClick={() => setShowColorPicker(true)}
                                        disabled={selectedVerses.size === 0}
                                        title={settings.language === 'af' ? 'Merk gekose verse' : 'Highlight selected verses'}
                                    >
                                        🖌️ <span className="btn-label">{settings.language === 'af' ? 'Merk' : 'Highlight'}</span>
                                    </button>
                                </div>
                            )}

                            <div
                                className="results-list"
                                style={{
                                    fontSize: `${settings.fontSize} px`,
                                    fontFamily: settings.fontFamily === 'serif' ? '"Merriweather", "Times New Roman", serif' : 'system-ui, -apple-system, sans-serif'
                                }}
                            >
                                {searchMode === 'semantic' && semanticSummary && (
                                    <div className="semantic-summary-box">
                                        <h3>{settings.language === 'af' ? 'Bybelse Nadinke 🕊️' : 'Biblical Reflection 🕊️'}</h3>
                                        <p>{semanticSummary}</p>
                                    </div>
                                )}

                                {searchMode === 'semantic' ? (
                                    semanticResults.map((verse, index) => {
                                        const key = `${verse.books.id} -${verse.chapter} -${verse.verse} -${verse.version} `;
                                        const isSelected = selectedVerses.has(key);
                                        return (
                                            <div key={index} className={`verse-card semantic-card ${isSelected ? 'selected' : ''}`} onClick={() => {
                                                navigate('/bible', {
                                                    state: {
                                                        bookId: verse.books.id,
                                                        chapter: verse.chapter,
                                                        targetVerse: verse.verse,
                                                        fromSearch: true,
                                                        searchParams: {
                                                            q: searchQuery,
                                                            version: searchVersion,
                                                            testament: searchTestament,
                                                            mode: searchMode
                                                        }
                                                    }
                                                });
                                            }}>
                                                <div className="result-header">
                                                    <div className="header-left">
                                                        <span className="result-ref">
                                                            {getLocalizedBookName(verse.books.name_full, verse.version || settings.language)} {verse.chapter}:{verse.verse}
                                                        </span>
                                                        <span className="semantic-badge">{settings.language === 'af' ? 'Bybelsoek Rede' : 'Bible Search Match'}</span>
                                                        <span className="result-version">
                                                            {verse.version}
                                                        </span>
                                                    </div>
                                                    <div className="selection-checkbox" id="tutorial-verse-select" onClick={(e) => toggleVerseSelection(key, e)}>
                                                        {isSelected ? '☑️' : '⬜'}
                                                    </div>
                                                </div>
                                                <p className="semantic-reason">
                                                    {verse.semanticReason}
                                                </p>
                                                <p className="result-text">
                                                    {verse.text}
                                                </p>
                                            </div>
                                        );
                                    })
                                ) : (
                                    results.map((verse, index) => {
                                        const key = `${verse.books.id} -${verse.chapter} -${verse.verse} -${verse.version} `;
                                        const isSelected = selectedVerses.has(key);
                                        return (
                                            <div key={index} className={`verse-card ${isSelected ? 'selected' : ''}`} onClick={() => {
                                                navigate('/bible', {
                                                    state: {
                                                        bookId: verse.books.id,
                                                        chapter: verse.chapter,
                                                        targetVerse: verse.verse,
                                                        fromSearch: true,
                                                        searchParams: {
                                                            q: searchQuery,
                                                            version: searchVersion,
                                                            testament: searchTestament,
                                                            mode: searchMode
                                                        }
                                                    }
                                                });
                                            }}>
                                                <div className="result-header">
                                                    <div className="header-left">
                                                        <span className="result-ref">
                                                            {getLocalizedBookName(verse.books.name_full, verse.version || settings.language)} {verse.chapter}:{verse.verse}
                                                        </span>
                                                        <span className="result-version">
                                                            {verse.version}
                                                        </span>
                                                    </div>
                                                    <div className="selection-checkbox" id="tutorial-verse-select" onClick={(e) => toggleVerseSelection(key, e)}>
                                                        {isSelected ? '☑️' : '⬜'}
                                                    </div>
                                                </div>
                                                <p className="result-text">
                                                    {highlightText(verse.text, activeSearchQuery)}
                                                </p>
                                            </div>
                                        );
                                    })
                                )}
                            </div>

                            {results.length >= 1000 && (
                                <p className="results-notice">
                                    Showing first 1000 results. Try a more specific search if you can't find what you're looking for.
                                </p>
                            )}
                        </>
                    ) : (
                        <div className="empty-state">
                            <div className="empty-icon">📖</div>
                            <h3>No verses found</h3>
                            <p>Try different keywords or check your spelling</p>
                        </div>
                    )
                ) : (
                    null // Clean home screen as requested
                )}
            </div>

            {/* Keyword / Concept Search — full-screen (same pattern as Bible Search) */}
            {showKeywordModal && (
                <div
                    className="book-selector-modal ai-research-modal keyword-search-modal"
                    onClick={handleCloseKeywordModal}
                >
                    <div
                        className="book-selector-content info-modal-content keyword-search-modal-content"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="modal-header ai-modal-header">
                            <div className="ai-modal-title-wrapper">
                                <span className="keyword-modal-icon">{searchMode === 'semantic' ? '🪄' : '🔍'}</span>
                                <h2 className="ai-modal-title">{keywordModalTitle}</h2>
                            </div>
                            <button type="button" className="close-btn back-to-results" onClick={handleCloseKeywordModal}>
                                {t.backToSearch}
                            </button>
                        </div>
                        <div className="modal-body info-body keyword-search-modal-body">
                            <form onSubmit={handleSearch} className="keyword-search-form">
                                <div className="search-bar-row keyword-modal-search-row">
                                    <input
                                        type="text"
                                        className="search-input input"
                                        id="tutorial-keyword-input"
                                        autoFocus
                                        placeholder={
                                            searchMode === 'semantic'
                                                ? (settings.language === 'af' ? "bv. 'ek voel alleen' of 'krag in moeilike tye'..." : "e.g., 'feeling lonely' or 'strength in hard times'...")
                                                : (settings.language === 'af' ? "Soek vir trefwoorde of verse..." : "Search for keywords or verses...")
                                        }
                                        value={searchQuery}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setSearchQuery(val);
                                            if (val.startsWith('/') && !val.includes(' ')) {
                                                setShowMainShortcutMenu(true);
                                                setShowHistory(false);
                                            } else {
                                                setShowMainShortcutMenu(false);
                                            }
                                        }}
                                    />
                                    {showMainShortcutMenu && (
                                        <div className="shortcut-popup main-search-shortcuts keyword-modal-shortcuts">
                                            <div className="shortcut-header">{settings.language === 'af' ? '⚡ Vinnige Bybelsoek' : '⚡ Quick Bible Search'}</div>
                                            {AI_SHORTCUTS.map((item) => (
                                                <button
                                                    key={item.cmd}
                                                    type="button"
                                                    className="shortcut-item"
                                                    onClick={() => {
                                                        setAiQuestion(item.cmd + ' ');
                                                        setShowMainShortcutMenu(false);
                                                        setShowKeywordModal(false);
                                                        setShowAIModal(true);
                                                    }}
                                                >
                                                    <span className="shortcut-icon">{item.icon}</span>
                                                    <span className="shortcut-cmd">{item.cmd}</span>
                                                    <span className="shortcut-desc">{item.desc}</span>
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        className={`history-toggle-btn ${showHistory ? 'active' : ''}`}
                                        id="tutorial-history"
                                        onClick={toggleHistory}
                                        title="Search History"
                                    >
                                        🕒
                                    </button>
                                </div>
                                {keywordSearchFilters}
                                <button
                                    type="submit"
                                    className="search-btn btn-primary keyword-modal-submit"
                                    disabled={loading || !searchQuery.trim()}
                                    onClick={(e) => {
                                        if (searchQuery.startsWith('/')) {
                                            e.preventDefault();
                                            setAiQuestion(searchQuery);
                                            setShowMainShortcutMenu(false);
                                            setShowKeywordModal(false);
                                            setShowAIModal(true);
                                        }
                                    }}
                                >
                                    {loading ? '...' : (searchMode === 'semantic' ? '🪄 Concept Search' : '🔍 Exact Search')}
                                </button>
                            </form>
                            {showHistory && history.length > 0 && (
                                <div className="history-dropdown keyword-modal-history">
                                    <div className="history-header">
                                        <span>{settings.language === 'af' ? 'Onlangse soektogte' : 'Recent Searches'}</span>
                                        <button type="button" className="clear-history-btn" onClick={clearHistory}>
                                            {settings.language === 'af' ? 'Vee uit' : 'Clear'}
                                        </button>
                                    </div>
                                    <div className="history-list">
                                        {history.map((item, i) => (
                                            <button
                                                key={i}
                                                type="button"
                                                className="history-item"
                                                onClick={() => {
                                                    const query = typeof item === 'string' ? item : item.query;
                                                    const mode = typeof item === 'string' ? 'exact' : item.mode;
                                                    setSearchQuery(query);
                                                    setSearchMode(mode);
                                                    isSearchingRef.current = true;
                                                    setSearchParams({ q: query, version: searchVersion, testament: searchTestament, mode });
                                                    setShowHistory(false);
                                                    setShowKeywordModal(false);
                                                }}
                                            >
                                                🕒 {(typeof item === 'string' ? item : item.query)}{' '}
                                                {typeof item !== 'string' && item.mode === 'semantic' ? <AIIcon className="inline-icon mini" /> : ''}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* AI Research Modal */}
            {
                showAIModal && (
                    <div
                        ref={aiModalRef}
                        className={`book-selector-modal ai-research-modal ${aiConversation.length > 0 ? 'has-conversation' : ''}`}
                        onClick={() => { setShowAIModal(false); setIsAnswerExpanded(false); }}
                    >
                        <div
                            className={`book-selector-content info-modal-content ${aiConversation.length > 0 && isAnswerExpanded ? 'fullscreen-ai' : ''}`}
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="modal-header ai-modal-header">
                                <div className="ai-modal-title-wrapper">
                                    <AIIcon className="header-icon" />
                                    <h2 className="ai-modal-title">{t.aiTitle}</h2>
                                </div>
                                <div className="header-controls">
                                    {/* Tutorial Mode Toggle in Modal */}
                                    <label className="tutorial-toggle-label ai-modal-tutorial-toggle">
                                        <input
                                            type="checkbox"
                                            checked={isTutorialMode}
                                            onChange={(e) => {
                                                const active = e.target.checked;
                                                setIsTutorialMode(active);
                                                setIsTutorialOpen(active);
                                                if (active) setTutorialStepIdx(8); // Start at AI Research Modal Intro
                                            }}
                                        />
                                        {settings.language === 'af' ? 'Handleiding-modus' : 'Tutorial Mode'}
                                    </label>
                                    <button className="close-btn back-to-results" onClick={() => { setShowAIModal(false); setIsAnswerExpanded(false); }}>
                                        {t.backToResults}
                                    </button>
                                </div>
                            </div>
                            <div className="modal-body info-body">
                                {!isAnswerExpanded && (
                                    <div className="info-section">
                                        <h3>{t.askQuestion}</h3>
                                        <textarea
                                            className="ai-question-input"
                                            id="tutorial-ai-input-modal"
                                            placeholder={t.aiPlaceholder}
                                            value={aiQuestion}
                                            onChange={(e) => {
                                                const val = e.target.value;
                                                setAiQuestion(val);
                                                // Show shortcut menu only if typing command (starts with / and no space yet)
                                                if (val.startsWith('/') && !val.includes(' ')) {
                                                    setShowShortcutMenu(true);
                                                } else {
                                                    setShowShortcutMenu(false);
                                                }
                                            }}
                                            rows={3}
                                        />

                                        {/* Shortcut popup menu - always show a hint if tutorial is on this step */}
                                        {(showShortcutMenu || (isTutorialOpen && tutorialSteps[tutorialStepIdx]?.target === '#tutorial-ai-shortcuts-modal')) && (
                                            <div className="shortcut-popup" id="tutorial-ai-shortcuts-modal">
                                                <div className="shortcut-header">{t.quickCommands}</div>
                                                {AI_SHORTCUTS.map((item) => (
                                                    <button
                                                        key={item.cmd}
                                                        className="shortcut-item"
                                                        onClick={() => {
                                                            setAiQuestion(item.cmd + ' ');
                                                            setShowShortcutMenu(false);
                                                        }}
                                                    >
                                                        <span className="shortcut-icon">{item.icon}</span>
                                                        <span className="shortcut-cmd">{item.cmd}</span>
                                                        <span className="shortcut-desc">{item.desc}</span>
                                                    </button>
                                                ))}
                                            </div>
                                        )}

                                        <button
                                            className="ai-submit-btn"
                                            onClick={() => {
                                                setShowShortcutMenu(false);
                                                submitAIQuestion();
                                            }}
                                            disabled={aiLoading || !aiQuestion.trim()}
                                        >
                                            {aiLoading ? t.thinking : t.submitQuestion}
                                        </button>
                                    </div>
                                )}

                                {aiConversation.length > 0 && (() => {
                                    const lastAiIdx = (() => {
                                        for (let i = aiConversation.length - 1; i >= 0; i--) {
                                            if (aiConversation[i].role === 'ai') return i;
                                        }
                                        return -1;
                                    })();
                                    return (
                                        <div
                                            className={`info-section ai-response ${isAnswerExpanded ? 'expanded' : ''}`}
                                            onDoubleClick={() => setIsAnswerExpanded(!isAnswerExpanded)}
                                        >
                                            <div className="ai-response-header">
                                                <h3>{t.biblicalAnswer}</h3>
                                                <div className="ai-response-actions">
                                                    <button
                                                        className="new-conversation-btn"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            startNewConversation();
                                                        }}
                                                        title={t.newConversation}
                                                    >
                                                        {t.newConversation}
                                                    </button>
                                                    <button
                                                        className={`copy-btn ${copyStatus === 'Copied!' ? 'success' : ''}`}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleAiResponseCopy();
                                                        }}
                                                        title={t.copyConversation}
                                                    >
                                                        {copyStatus === 'Copied!' ? '✅ ' : '📋 '}{copyStatus === 'Copied!' ? t.copied : t.copy}
                                                    </button>
                                                    {!isAnswerExpanded && (
                                                        <button
                                                            className="expand-btn"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setIsAnswerExpanded(true);
                                                            }}
                                                        >
                                                            {t.expand}
                                                        </button>
                                                    )}
                                                    {isAnswerExpanded && (
                                                        <button
                                                            className="collapse-btn"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setIsAnswerExpanded(false);
                                                            }}
                                                        >
                                                            {t.collapse}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="ai-conversation-thread">
                                                {aiConversation.map((turn, idx) => (
                                                    turn.role === 'user' ? (
                                                        <div key={idx} className="ai-turn ai-turn-user">
                                                            <div className="ai-turn-label">{t.youLabel}</div>
                                                            <div className="ai-turn-bubble ai-turn-bubble-user">
                                                                {turn.content}
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <div key={idx} className="ai-turn ai-turn-ai">
                                                            <div className="ai-turn-label">{t.aiLabel}</div>
                                                            <div className={`ai-answer ai-turn-bubble-ai ${idx === lastAiIdx ? 'latest' : ''}`}>
                                                                {formatAIResponse(turn.content)}
                                                            </div>
                                                        </div>
                                                    )
                                                ))}

                                                {followUpLoading && (
                                                    <div className="ai-turn ai-turn-ai">
                                                        <div className="ai-turn-label">{t.aiLabel}</div>
                                                        <div className="ai-answer ai-turn-bubble-ai loading">
                                                            {t.followUpThinking}
                                                        </div>
                                                    </div>
                                                )}
                                            </div>

                                            <div
                                                className="ai-chat-bottom-stack"
                                                onClick={(e) => e.stopPropagation()}
                                                onDoubleClick={(e) => e.stopPropagation()}
                                            >
                                                {aiChatVerseRefs.length > 0 && (
                                                    <div className="ai-verse-index">
                                                        <div className="ai-verse-index-heading">{t.versesInChat(aiChatVerseRefs.length)}</div>
                                                        <p className="ai-verse-index-note">{t.autoHighlightNote}</p>
                                                        <div className="ai-verse-index-list">
                                                            {aiChatVerseRefs.map((ref) => (
                                                                <button
                                                                    key={ref.key}
                                                                    type="button"
                                                                    className="ai-verse-index-chip"
                                                                    onClick={() => handleCitationClick(ref.displayRef)}
                                                                    title="Open in Bible"
                                                                >
                                                                    {ref.displayRef}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}

                                                {/* Follow-up input – lets the user dialog with the AI */}
                                                <div className="ai-followup-section">
                                                    <div className="ai-followup-heading">{t.followUpHeading}</div>
                                                    <textarea
                                                        ref={followUpInputRef}
                                                        className="ai-followup-input"
                                                        placeholder={t.followUpPlaceholder}
                                                        value={followUpQuestion}
                                                        onChange={(e) => setFollowUpQuestion(e.target.value)}
                                                        onFocus={() => {
                                                            aiModalRef.current?.classList.add('keyboard-visible');
                                                            const reveal = () => {
                                                                followUpInputRef.current?.scrollIntoView({
                                                                    block: 'end',
                                                                    inline: 'nearest',
                                                                });
                                                            };
                                                            requestAnimationFrame(reveal);
                                                            window.setTimeout(reveal, 350);
                                                        }}
                                                        enterKeyHint="send"
                                                        autoComplete="off"
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter' && !e.shiftKey) {
                                                                e.preventDefault();
                                                                submitFollowUp();
                                                            }
                                                        }}
                                                        rows={2}
                                                        disabled={followUpLoading}
                                                    />
                                                    <button
                                                        className="ai-followup-btn"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            submitFollowUp();
                                                        }}
                                                        disabled={followUpLoading || !followUpQuestion.trim()}
                                                    >
                                                        {followUpLoading ? t.followUpThinking : t.askFollowUp}
                                                    </button>
                                                </div>
                                            </div>

                                            {isAnswerExpanded && (
                                                <div className="expanded-nav-buttons">
                                                    <button onClick={() => navigate('/bible')}>📖 Bible</button>
                                                    <button onClick={() => { setIsAnswerExpanded(false); setShowAIModal(false); }}>🔍 Search</button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })()}



                                {!isAnswerExpanded && (
                                    <div className="info-footer" id="tutorial-ai-quota">
                                        <p>{t.questionsRemaining(quotaInfo.remaining, quotaInfo.quota)}</p>
                                        <p style={{ fontSize: '0.75rem', marginTop: '5px' }}>{t.aiDisclaimer}</p>
                                    </div>
                                )}

                                {/* AI History Section */}
                                {aiHistory.length > 0 ? (
                                    <div className="ai-history-section" id="tutorial-ai-history-modal">
                                        <button
                                            className="ai-history-toggle"
                                            onClick={() => setShowAIHistory(!showAIHistory)}
                                        >
                                            {t.prevQuestions(aiHistory.length)}
                                            <span className={`toggle-arrow ${showAIHistory ? 'open' : ''}`}>▼</span>
                                        </button>

                                        {showAIHistory && (
                                            <div className="ai-history-list">
                                                {aiHistory.map((item, idx) => (
                                                    <div key={idx} className="ai-history-item">
                                                        <div className="ai-history-question">
                                                            <span className="question-text">❓ {item.question}</span>
                                                            <button
                                                                className="reask-btn"
                                                                onClick={() => {
                                                                    const conversation = buildConversationFromHistoryItem(item);
                                                                    const rootQuestion = conversation.find(turn => turn.role === 'user')?.content || item.question;
                                                                    setAiQuestion(rootQuestion);
                                                                    setFollowUpQuestion('');
                                                                    if (conversation.length > 0) {
                                                                        setAiConversation(conversation);
                                                                        const lastAi = [...conversation].reverse().find(turn => turn.role === 'ai');
                                                                        setAiResponse(lastAi ? lastAi.content : (item.answer || null));
                                                                        setIsAnswerExpanded(true);
                                                                    } else if (item.answer) {
                                                                        setAiResponse(item.answer);
                                                                        setAiConversation([
                                                                            { role: 'user', content: item.question },
                                                                            { role: 'ai', content: item.answer }
                                                                        ]);
                                                                        setIsAnswerExpanded(true);
                                                                    } else {
                                                                        setAiResponse(null);
                                                                        setAiConversation([]);
                                                                    }
                                                                }}
                                                                title="View this answer"
                                                            >
                                                                {t.view}
                                                            </button>
                                                        </div>
                                                        <div className="ai-history-date">
                                                            {new Date(item.timestamp).toLocaleDateString(settings.language === 'af' ? 'af-ZA' : 'en-US')}
                                                        </div>
                                                    </div>
                                                ))}
                                                <button
                                                    className="clear-ai-history-btn"
                                                    onClick={() => {
                                                        if (window.confirm(settings.language === 'af' ? 'Is jy seker jy wil jou geskiedenis uitvee?' : 'Are you sure you want to clear your history?')) {
                                                            setAiHistory([]);
                                                            localStorage.removeItem('ai_search_history');
                                                        }
                                                    }}
                                                >
                                                    {t.clearHistory}
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <div className="ai-history-section empty-history" style={{ textAlign: 'center', opacity: 0.5, padding: '20px', paddingBottom: '250px' }}>
                                        <p>{settings.language === 'af' ? 'Geen vorige vrae nie' : 'No previous questions yet'}</p>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )
            }

            {/* Help Info Modal */}
            {
                showHelpModal && (
                    <SearchHelpModal
                        onClose={() => setShowHelpModal(false)}
                        language={settings.language}
                    />
                )
            }
            <ColorPickerModal
                isOpen={showColorPicker}
                onClose={() => setShowColorPicker(false)}
                onSelectColor={handleBulkHighlight}
                allowNaming={true}
                language={settings.language}
            />

            <TutorialOverlay
                isOpen={isTutorialOpen}
                setIsOpen={setIsTutorialOpen}
                steps={tutorialSteps}
                language={settings.language}
                externalStepIdx={isTutorialMode ? tutorialStepIdx : null}
                onNext={(idx) => {
                    // Final step check
                    if (idx === tutorialSteps.length - 1) {
                        setIsTutorialOpen(false);
                        setIsTutorialMode(false);
                        setTutorialStepIdx(0);
                        localStorage.setItem('search_tutorial_completed', 'true');
                        // Navigate to profile to show highlights as requested
                        localStorage.setItem('profile_tutorial_trigger', 'true');
                        navigate('/profile');
                        return;
                    }

                    if (isTutorialMode) {
                        // If we are on the AI Research step (Step 3, index 2) and move to next, open the modal
                        if (idx === 2) {
                            handleAskAI();
                        }
                        setTutorialStepIdx(prev => Math.min(prev + 1, tutorialSteps.length - 1));
                    }
                }}
                onComplete={() => {
                    setIsTutorialOpen(false);
                    setIsTutorialMode(false);
                    setTutorialStepIdx(0);
                    localStorage.setItem('search_tutorial_completed', 'true');
                }}
            />
        </div >
    );
}

export default Search;
