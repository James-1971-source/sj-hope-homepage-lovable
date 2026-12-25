import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  ExternalLink,
  FileText,
  Info,
  Mail,
  Phone,
  RotateCcw,
  Send,
  ShieldAlert,
  Sprout,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

/* ------------------------------------------------------------------ */
/* 설정 — S&J희망나눔 AI 안내 도우미 '희망이'                            */
/* 비밀값은 절대 여기(클라이언트)에 넣지 않는다. 키는 Edge Function      */
/* (supabase/functions/sj-chatbot) 의 Secrets 에만 존재한다.            */
/* ------------------------------------------------------------------ */

const HOPE = {
  name: "희망이",
  org: "사단법인 S&J희망나눔",
  phone: "053-428-7942",
  phoneTel: "tel:0534287942",
  email: "sjfoundation@sj-hs.or.kr",
  address: "대구광역시 중구 동덕로 115, 진석타워 9층 906호",
  donateUrl: "https://www.sj-hs.or.kr/donate",
  recruitUrl: "https://www.sj-hs.or.kr/recruitment",
  maxInputChars: 500,
  maxHistoryMessages: 12,
  functionName: "sj-chatbot",
} as const;

const QUICK_REPLIES: { label: string; text: string }[] = [
  { label: "후원 안내", text: "후원은 어떻게 하나요?" },
  { label: "교육·프로그램", text: "IT 교육과 외국어 교육 사업이 궁금해요" },
  { label: "자원봉사·재능기부", text: "재능기부 활동가 모집에 대해 알려주세요" },
  { label: "위치·연락처", text: "기관 위치와 연락처를 알려주세요" },
];

const INQUIRY_CATEGORIES = [
  "후원 문의",
  "교육 프로그램",
  "재능기부·자원봉사",
  "기관 협력·제휴",
  "기타",
] as const;

type InquiryCategory = (typeof INQUIRY_CATEGORIES)[number];

const GREETING = `안녕하세요! ${HOPE.org} AI 안내 도우미 '${HOPE.name}'이에요. 후원, 교육 프로그램, 재능기부, 위치·연락처 등 궁금한 점을 물어보세요.\n주민등록번호·계좌번호·카드번호 같은 민감한 개인정보는 입력하지 마세요.`;

const OFFLINE_NOTICE =
  "지금은 실시간 AI 연결 대신 기본 안내로 답변드려요. 자세한 내용은 053-428-7942 또는 sjfoundation@sj-hs.or.kr로 문의하실 수 있어요.";

const SENSITIVE_REPLY =
  "잠깐! 입력하신 내용에 주민등록번호·카드번호·계좌번호처럼 민감할 수 있는 정보가 보여요.\n안전을 위해 해당 정보는 처리하지 않았어요. 그 부분을 지우고 다시 질문해 주세요.";

const UNKNOWN_REPLY = `아직 답변을 준비하지 못한 질문이에요. 담당자에게 연결해 드릴게요.\n전화: ${HOPE.phone}\n이메일: ${HOPE.email}\n'상담·문의 접수'에서 연락처와 문의 내용을 남겨 주시면 담당자가 확인 후 연락드려요.`;

const INQUIRY_FAIL_MESSAGE = `지금은 온라인 접수 저장이 어려워요. 입력하신 내용은 그대로 두었으니, 번거롭지만 전화 ${HOPE.phone} 또는 이메일 ${HOPE.email}로 문의해 주세요.`;

/* ------------------------------------------------------------------ */
/* 타입                                                                */
/* ------------------------------------------------------------------ */

type MessageAction =
  | { kind: "link"; label: string; href: string }
  | { kind: "inquiry"; label: string };

type Message = {
  id: number;
  role: "user" | "bot" | "note";
  text: string;
  actions?: MessageAction[];
};

type OfflineReply = {
  text: string;
  actions?: MessageAction[];
  suggestForm?: boolean;
};

type InquiryForm = {
  name: string;
  contact: string;
  category: InquiryCategory;
  message: string;
  consent: boolean;
  website: string; // honeypot (사람에게는 숨김)
};

type FormErrors = Partial<Record<"name" | "contact" | "message" | "consent", string>>;

type Receipt = {
  submittedAt: string;
  category: InquiryCategory;
};

/* ------------------------------------------------------------------ */
/* 유틸                                                                */
/* ------------------------------------------------------------------ */

function isSensitive(raw: string): boolean {
  if (/\b\d{6}\s*[-–]\s*\d{7}\b/.test(raw)) return true; // 주민등록번호 형태
  if (/\b(?:\d{4}[\s-]?){3}\d{4}\b/.test(raw)) return true; // 카드번호 형태
  if (/\b\d{2,3}[\s-]?\d{2,6}[\s-]?\d{4,8}\b/.test(raw) && /(계좌|입금|송금|통장)/.test(raw)) return true;
  return false;
}

function maskSensitive(raw: string): string {
  return raw
    .replace(/\b\d{6}\s*[-–]\s*\d{7}\b/g, "******-*******")
    .replace(/\b(?:\d{4}[\s-]?){3}\d{4}\b/g, "****-****-****-****")
    .replace(/\d{4,}/g, (m) => (m.length >= 6 ? `${m.slice(0, 2)}****${m.slice(-1)}` : m));
}

const ACTION = {
  donate: { kind: "link", label: "해피나눔 후원 페이지", href: HOPE.donateUrl } as MessageAction,
  recruit: { kind: "link", label: "재능기부 모집 페이지", href: HOPE.recruitUrl } as MessageAction,
  phone: { kind: "link", label: `전화 ${HOPE.phone}`, href: HOPE.phoneTel } as MessageAction,
  mail: { kind: "link", label: "이메일 문의", href: `mailto:${HOPE.email}` } as MessageAction,
  inquiry: { kind: "inquiry", label: "상담·문의 접수" } as MessageAction,
};

/* ------------------------------------------------------------------ */
/* 오프라인 폴백 지식베이스 (확인된 사실만)                              */
/* Edge Function 미배포·키 미설정·오류 시에도 위젯이 끊기지 않도록       */
/* ------------------------------------------------------------------ */

function offlineContact(): OfflineReply {
  return {
    text: `${HOPE.org} 위치와 연락처예요.\n주소: ${HOPE.address}\n전화: ${HOPE.phone}\n이메일: ${HOPE.email}\n운영·상담 시간은 담당자 확인이 필요해요.`,
    actions: [ACTION.phone, ACTION.mail, ACTION.inquiry],
    suggestForm: true,
  };
}

function offlineDonate(): OfflineReply {
  return {
    text: `여러분의 관심이 청소년의 희망이 됩니다. S&J희망나눔은 해피나눔 후원시스템(${HOPE.donateUrl})에서 후원 신청을 받고 있어요.\n후원 페이지 금액 버튼: 10,000원 / 30,000원 / 50,000원 / 100,000원\n후원 혜택: 기부금 영수증 발급, 후원 소식지·연간 활동보고서 제공, 후원자 감사 행사 초대\n정기후원 최소 금액 등 세부 기준은 담당자 확인이 필요해요. ${HOPE.phone}로 문의해 주세요.`,
    actions: [ACTION.donate, ACTION.phone, ACTION.inquiry],
    suggestForm: true,
  };
}

function offlineAccount(): OfflineReply {
  return {
    text: `홈페이지 후원 페이지에 안내된 후원 계좌는 하나은행 501-910055-21605, 대구은행 504-10-319709-1 (예금주 에스앤제이(S&J)희망나눔)이에요.\n입금 전 꼭 후원 페이지의 최신 안내를 확인해 주세요. 궁금한 점은 ${HOPE.phone}로 확인해 주세요.`,
    actions: [ACTION.donate, ACTION.phone],
    suggestForm: true,
  };
}

function offlineAmount(): OfflineReply {
  return {
    text: `후원 페이지에서 10,000원 / 30,000원 / 50,000원 / 100,000원 금액 버튼을 선택할 수 있어요.\n정기후원 최소 금액과 결제 방법은 담당자 확인이 필요해요. ${HOPE.phone}로 문의하시거나 '상담·문의 접수'로 남겨 주세요.`,
    actions: [ACTION.donate, ACTION.phone, ACTION.inquiry],
    suggestForm: true,
  };
}

function offlineReceipt(): OfflineReply {
  return {
    text: `후원해 주시면 기부금 영수증이 발급돼요.\n발급 절차·시기·필요한 서류는 담당자 확인이 필요한 부분이라 ${HOPE.phone} 또는 ${HOPE.email}로 문의하시거나 '상담·문의 접수'로 남겨 주시면 안내드려요.`,
    actions: [ACTION.phone, ACTION.mail, ACTION.inquiry],
    suggestForm: true,
  };
}

function offlineHours(): OfflineReply {
  return {
    text: `정확한 운영·상담 시간은 담당자 확인이 필요해요.\n${HOPE.phone} 또는 ${HOPE.email}로 문의하시거나 '상담·문의 접수'로 남겨 주시면 담당자가 확인 후 연락드려요.`,
    actions: [ACTION.phone, ACTION.inquiry],
    suggestForm: true,
  };
}

function offlineVolunteer(): OfflineReply {
  return {
    text: `S&J희망나눔은 청소년에게 외국어·IT 교육을 지도할 재능기부 활동가를 모집해요.\n대상: 대구 지역 거주, 아동·청소년 외국어 교육이 가능한 분(휴학생·대학생 우대)\n접수: 구글폼 온라인 접수\n2026년 하반기 모집은 마감되었어요. 다음 모집 공고는 홈페이지 모집 페이지와 공지사항에서 확인해 주세요.\n문의: 사업운영팀 ${HOPE.phone}, ${HOPE.email}`,
    actions: [ACTION.recruit, ACTION.inquiry],
    suggestForm: true,
  };
}

function offlineEducation(kinds: { it: boolean; foreign: boolean; global: boolean }): OfflineReply {
  const lines: string[] = [];
  if (kinds.global) lines.push("글로벌 드림 프로젝트: 청소년의 글로벌 역량 강화를 위한 통합 교육 지원 프로그램이에요.");
  if (kinds.it) {
    lines.push(
      "IT 교육 지원 사업: 지역아동센터·청소년문화의집 등에서 VR·AR·메타버스·AI 등 미래 기술을 체험·학습하도록 지원해요. AI로 노래 만들기, 웹툰 만들기, 영상 만들기 같은 실습을 진행하고, 일정은 주 1~2회예요.",
    );
  }
  if (kinds.foreign) {
    lines.push(
      "외국어 교육 지원 사업: 경제적 어려움으로 외국어를 배울 기회가 없던 청소년에게 영어·일본어·중국어 등 학습 기회를 제공하고, 해당 언어 전공 활동가와 멘토-멘티 관계를 맺어 지원해요. 2026년 하반기에는 대구·서울 7개 기관에서 운영했어요.",
    );
  }
  if (lines.length === 0) {
    lines.push("글로벌 드림 프로젝트, IT 교육 지원 사업, 외국어 교육 지원 사업 등 청소년 교육 지원 사업을 운영하고 있어요.");
  }
  lines.push(`2027년 모집 일정과 세부 커리큘럼은 담당자 확인이 필요해요. ${HOPE.phone}로 문의해 주세요.`);
  return {
    text: `S&J희망나눔 교육 지원 사업 안내예요.\n${lines.join("\n")}`,
    actions: [ACTION.inquiry, ACTION.phone],
    suggestForm: true,
  };
}

function offlinePrograms(): OfflineReply {
  return {
    text: `S&J희망나눔은 학습·상담·문화 등 종합적인 지원으로 청소년들의 성장을 돕고 있어요.\n주요 사업: 글로벌 드림 프로젝트, IT 교육 지원 사업, 외국어 교육 지원 사업, IT 교육장 구축 지원 사업, 아동복지시설 지원 사업, 문화 체험 지원 사업, 교육비 지원 사업, 해외문화탐방, S&J 드림 아카이브(dream.sj-hs.or.kr)\n신청 일정·대상 등 세부 내용은 담당자 확인이 필요해요. ${HOPE.phone}로 문의해 주세요.`,
    actions: [ACTION.inquiry, ACTION.phone],
    suggestForm: true,
  };
}

function offlineCounsel(): OfflineReply {
  return {
    text: `문의 내용을 남겨 주시면 담당자가 확인할 수 있어요. '상담·문의 접수'에서 문의 유형과 연락처를 남겨 주세요.\n전화: ${HOPE.phone}\n이메일: ${HOPE.email}`,
    actions: [ACTION.inquiry, ACTION.phone, ACTION.mail],
    suggestForm: true,
  };
}

function offlineGreeting(): OfflineReply {
  return {
    text: `안녕하세요! ${HOPE.org} AI 안내 도우미 '${HOPE.name}'이에요. 무엇을 도와드릴까요? 아래 빠른 질문을 눌러 보셔도 좋아요.`,
  };
}

function offlineUnknown(): OfflineReply {
  return {
    text: UNKNOWN_REPLY,
    actions: [ACTION.inquiry, ACTION.phone, ACTION.mail],
    suggestForm: true,
  };
}

function getOfflineReply(raw: string): OfflineReply {
  const t = raw.toLowerCase();
  const c = t.replace(/\s+/g, "");
  const has = (...keys: string[]) => keys.some((k) => c.includes(k));

  const itMatch = /\bit\b|아이티|코딩|프로그래밍|인공지능|\bai\b|노래|웹툰|영상|컴퓨터|디지털|소프트웨어/.test(t);
  const foreignMatch = has("외국어", "영어", "중국어", "일본어", "제2외국어", "스페인어", "프랑스어", "언어");
  const globalMatch = has("글로벌", "드림프로젝트", "해외문화탐방", "문화탐방");

  if (has("기부금", "영수증", "소득공제", "세액공제")) return offlineReceipt();
  if (has("운영시간", "상담시간", "영업시간", "몇시", "언제", "시간")) return offlineHours();
  if (has("위치", "주소", "오시는길", "오시는", "찾아오", "어디", "동덕로", "진석타워", "지도", "약도")) return offlineContact();
  if (has("전화", "번호", "연락처", "사무국", "통화", "tel")) return offlineContact();
  if (has("메일", "이메일", "email", "mail")) return offlineContact();
  if (has("계좌", "입금", "송금")) return offlineAccount();
  if (has("최소금액", "금액", "얼마", "비용", "가격", "결제", "납부", "후원금")) return offlineAmount();
  if (has("봉사", "재능기부", "활동가", "서포터즈", "홍보단")) return offlineVolunteer();
  if (itMatch || foreignMatch || globalMatch) {
    return offlineEducation({ it: itMatch, foreign: foreignMatch, global: globalMatch });
  }
  if (has("후원", "기부", "해피나눔", "정기후원", "일시후원")) return offlineDonate();
  if (has("프로그램", "교육", "수업", "신청", "수강", "대상", "초등", "중등", "고등", "아동", "청소년", "학생", "방과후")) {
    return offlinePrograms();
  }
  if (has("상담", "문의", "담당", "연결", "직원", "사람")) return offlineCounsel();
  if (/^(안녕|하이|헬로|반가|안뇽|hello|hi|hey)/.test(c) || has("안녕하세요", "반갑습니다")) return offlineGreeting();
  if (has("고마", "감사", "thank")) return { text: "도움이 되었다니 기뻐요! 더 궁금한 점이 있으면 언제든 물어봐 주세요." };
  return offlineUnknown();
}

/* ------------------------------------------------------------------ */
/* Edge Function 호출 (실시간 AI) — 실패 시 오프라인 폴백                 */
/* ------------------------------------------------------------------ */

type EdgeOutcome =
  | { kind: "reply"; reply: string; suggestForm: boolean }
  | { kind: "offline"; permanent: boolean };

type EdgeErrorBody = { status?: number; error?: string; fallback?: boolean };

async function readEdgeError(error: unknown): Promise<EdgeErrorBody> {
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.clone === "function") {
    const status = ctx.status;
    try {
      const body = await ctx.clone().json();
      return { status, error: typeof body?.error === "string" ? body.error : undefined, fallback: !!body?.fallback };
    } catch {
      return { status };
    }
  }
  return {};
}

async function callChatEdge(history: { role: "user" | "assistant"; content: string }[]): Promise<EdgeOutcome> {
  try {
    const { data, error } = await supabase.functions.invoke(HOPE.functionName, {
      body: { messages: history },
    });

    if (!error && data && typeof data === "object") {
      const d = data as { ok?: boolean; reply?: unknown; suggestForm?: unknown };
      if (d.ok && typeof d.reply === "string" && d.reply.trim()) {
        return { kind: "reply", reply: d.reply.trim(), suggestForm: !!d.suggestForm };
      }
    }

    if (error) {
      const info = await readEdgeError(error);
      // 미배포(404) · 키 미설정(503 not_configured) · 네트워크 오류 → 이번 세션은 오프라인 기본 안내로 전환
      const permanent =
        info.status === 404 ||
        (info.status === 503 && info.error === "not_configured") ||
        info.status === undefined;
      if (import.meta.env.DEV) {
        console.warn("[희망이] Edge Function 사용 불가 — 오프라인 안내로 폴백:", info.status ?? "no_response", info.error ?? "");
      }
      return { kind: "offline", permanent };
    }

    return { kind: "offline", permanent: false };
  } catch (err) {
    if (import.meta.env.DEV) {
      console.warn("[희망이] Edge Function 호출 실패 — 오프라인 안내로 폴백:", (err as Error)?.name ?? "unknown");
    }
    return { kind: "offline", permanent: true };
  }
}

/* ------------------------------------------------------------------ */
/* 상담·문의 접수 — chatbot_inquiries 테이블 insert 시도                 */
/* 테이블 미적용·권한 오류 시에도 사용자에게 전화/메일 안내를 보여 준다    */
/* ------------------------------------------------------------------ */

async function submitInquiryRow(form: InquiryForm): Promise<{ ok: true } | { ok: false }> {
  try {
    const { error } = await supabase.from("chatbot_inquiries").insert({
      category: form.category,
      name: form.name.trim(),
      contact: form.contact.trim(),
      message: form.message.trim(),
      consent_checked: true,
      consent_text_version: "v1",
      source: "homepage_chatbot",
      page_url: `${window.location.pathname}${window.location.search}`,
    });
    if (error) {
      if (import.meta.env.DEV) {
        console.warn("[희망이] 문의 저장 실패:", error.code ?? "unknown_error");
      }
      return { ok: false };
    }
    return { ok: true };
  } catch (err) {
    if (import.meta.env.DEV) {
      console.warn("[희망이] 문의 저장 예외:", (err as Error)?.name ?? "unknown");
    }
    return { ok: false };
  }
}

/* ------------------------------------------------------------------ */
/* 액션 버튼                                                            */
/* ------------------------------------------------------------------ */

function MessageActionButton({ action, onInquiry }: { action: MessageAction; onInquiry: () => void }) {
  const base =
    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FEB] focus-visible:ring-offset-1";
  if (action.kind === "inquiry") {
    return (
      <button
        type="button"
        onClick={onInquiry}
        className={`${base} border-transparent bg-[#1F6FEB] text-white hover:bg-[#1859C9]`}
      >
        <FileText className="h-3 w-3" aria-hidden="true" />
        {action.label}
      </button>
    );
  }
  const external = /^https?:/i.test(action.href);
  const isPhone = action.href.startsWith("tel:");
  const isMail = action.href.startsWith("mailto:");
  const Icon = external ? ExternalLink : isPhone ? Phone : isMail ? Mail : FileText;
  return (
    <a
      href={action.href}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className={`${base} border-[#bcdcff] bg-white text-[#1656B4] hover:bg-[#F2F9FF]`}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {action.label}
    </a>
  );
}

/* ------------------------------------------------------------------ */
/* 메인 컴포넌트                                                        */
/* ------------------------------------------------------------------ */

export default function HopeChatWidget() {
  const location = useLocation();
  // 관리자 페이지에서는 위젯을 렌더링하지 않는다.
  if (location.pathname.startsWith("/admin")) return null;
  return <HopeChatWidgetInner />;
}

function HopeChatWidgetInner() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"chat" | "inquiry">("chat");
  const [messages, setMessages] = useState<Message[]>(() => [
    { id: 1, role: "bot", text: GREETING },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
  const [tipDismissed, setTipDismissed] = useState(false);

  const [form, setForm] = useState<InquiryForm>({
    name: "",
    contact: "",
    category: "후원 문의",
    message: "",
    consent: false,
    website: "",
  });
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  const idRef = useRef(2);
  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const nextId = () => idRef.current++;
  const offlineAnnouncedRef = useRef(false);

  // 대화 원문은 메모리(state)에만 둔다 — localStorage 등에 저장하지 않는다.
  const apiHistory = useMemo(() => {
    const dialog = messages
      .filter((m): m is Message & { role: "user" | "bot" } => m.role === "user" || m.role === "bot")
      .map((m) => ({ role: m.role === "user" ? ("user" as const) : ("assistant" as const), content: m.text }));
    const firstUser = dialog.findIndex((m) => m.role === "user");
    if (firstUser < 0) return [];
    return dialog.slice(firstUser).slice(-HOPE.maxHistoryMessages);
  }, [messages]);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    if (open && view === "chat") scrollToBottom();
  }, [messages, busy, open, view, scrollToBottom]);

  // 열기/닫기 시 포커스 이동
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      if (view === "chat") inputRef.current?.focus();
      else nameRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [open, view]);

  const closeWidget = useCallback(() => {
    setOpen(false);
    launcherRef.current?.focus();
  }, []);

  // ESC 닫기 + Tab 포커스 트랩
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        launcherRef.current?.focus();
        return;
      }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const pushMessage = useCallback((msg: Omit<Message, "id">) => {
    setMessages((prev) => [...prev, { ...msg, id: nextId() }]);
  }, []);

  const pushNoticeOnce = useCallback(() => {
    if (offlineAnnouncedRef.current) return;
    offlineAnnouncedRef.current = true;
    setOfflineMode(true);
    pushMessage({ role: "note", text: OFFLINE_NOTICE });
  }, [pushMessage]);

  const ask = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || busy) return;
      setInput("");

      const sensitive = isSensitive(text);
      pushMessage({ role: "user", text: sensitive ? maskSensitive(text) : text });

      if (sensitive) {
        pushMessage({ role: "bot", text: SENSITIVE_REPLY });
        return;
      }

      setBusy(true);
      try {
        if (!offlineMode) {
          const history = [...apiHistory, { role: "user" as const, content: text }].slice(-HOPE.maxHistoryMessages);
          const outcome = await callChatEdge(history);
          if (outcome.kind === "reply") {
            pushMessage({
              role: "bot",
              text: outcome.reply,
              actions: outcome.suggestForm ? [ACTION.inquiry] : undefined,
            });
            return;
          }
          if (outcome.permanent) pushNoticeOnce();
        }

        // 오프라인(기본 지식베이스) 폴백
        const reply = getOfflineReply(text);
        pushMessage({ role: "bot", text: reply.text, actions: reply.actions });
      } finally {
        setBusy(false);
      }
    },
    [apiHistory, busy, offlineMode, pushMessage, pushNoticeOnce],
  );

  const resetChat = useCallback(() => {
    const fresh: Message[] = [{ id: nextId(), role: "bot", text: GREETING }];
    if (offlineMode) fresh.push({ id: nextId(), role: "note", text: OFFLINE_NOTICE });
    setMessages(fresh);
    setBusy(false);
    setInput("");
    setView("chat");
  }, [offlineMode]);

  const openInquiry = useCallback(() => {
    setReceipt(null);
    setSubmitError(null);
    setErrors({});
    setForm((prev) => {
      if (prev.message.trim()) return prev;
      const lastUser = [...messages].reverse().find((m) => m.role === "user");
      if (!lastUser || isSensitive(lastUser.text)) return prev;
      return { ...prev, message: lastUser.text.slice(0, 2000) };
    });
    setView("inquiry");
  }, [messages]);

  const validateForm = (): boolean => {
    const next: FormErrors = {};
    const name = form.name.trim();
    const contact = form.contact.trim();
    const message = form.message.trim();

    if (!name) next.name = "이름을 입력해 주세요.";
    else if (name.length > 50) next.name = "이름은 50자 이하로 입력해 주세요.";

    const phoneOk = /^0\d{1,2}-?\d{3,4}-?\d{4}$/.test(contact.replace(/\s+/g, ""));
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contact);
    if (!contact) next.contact = "연락처를 입력해 주세요.";
    else if (!phoneOk && !emailOk) next.contact = "전화번호(예: 010-0000-0000) 또는 이메일 주소로 입력해 주세요.";

    if (!message) next.message = "문의 내용을 입력해 주세요.";
    else if (message.length < 5) next.message = "문의 내용은 5자 이상 입력해 주세요.";
    else if (message.length > 2000) next.message = "문의 내용은 2,000자 이하로 입력해 주세요.";
    else if (isSensitive(message)) next.message = "민감한 개인정보(주민등록번호·카드번호 등)는 입력하지 마세요. 해당 부분을 지우고 다시 작성해 주세요.";

    if (!form.consent) next.consent = "개인정보 수집·이용에 동의해 주세요.";

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitError(null);
    if (!validateForm()) return;

    setSubmitting(true);
    try {
      // honeypot 에 값이 있으면 스팸으로 보고 저장하지 않는다.
      const isBot = form.website.trim().length > 0;
      const result = isBot ? ({ ok: true } as const) : await submitInquiryRow(form);
      if (result.ok) {
        setReceipt({ submittedAt: new Date().toISOString(), category: form.category });
        setForm({ name: "", contact: "", category: form.category, message: "", consent: false, website: "" });
        setErrors({});
      } else {
        setSubmitError(INQUIRY_FAIL_MESSAGE);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const updateForm = <K extends keyof InquiryForm>(key: K, value: InquiryForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (key in errors) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key as keyof FormErrors];
        return next;
      });
    }
  };

  const handleInputKeys = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void ask(input);
    }
  };

  const handleTextareaGrow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  };

  const openWidget = () => {
    setOpen(true);
    setTipDismissed(true);
  };

  const formatReceiptTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  return (
    <>
      {/* 플로팅 런처 */}
      {!open && (
        <div className="fixed bottom-5 right-4 z-[9999] flex items-center gap-2 sm:bottom-6 sm:right-6">
          {!tipDismissed && (
            <button
              type="button"
              onClick={openWidget}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-[#FFE0B2] bg-white px-3.5 py-2 text-[12.5px] font-semibold text-[#7A4A0B] shadow-lg transition-transform hover:-translate-y-0.5 motion-reduce:transform-none"
            >
              <Sprout className="h-3.5 w-3.5 text-[#F79332]" aria-hidden="true" />
              궁금한 점은 희망이에게
            </button>
          )}
          <button
            ref={launcherRef}
            type="button"
            onClick={openWidget}
            aria-label="S&J희망나눔 AI 상담 '희망이' 열기"
            className="relative flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-[#F79332] to-[#FFB65C] text-white shadow-[0_10px_24px_rgba(247,147,50,0.42)] ring-4 ring-white transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-[#1F6FEB] motion-reduce:transform-none"
          >
            <Sprout className="h-6 w-6" aria-hidden="true" />
            <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-white bg-[#22C55E]" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* 채팅 패널 */}
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="hope-chat-title"
          className="fixed inset-0 z-[9999] flex h-[100dvh] w-full flex-col overflow-hidden bg-[#F7FBFF] sm:inset-auto sm:bottom-6 sm:right-6 sm:h-[600px] sm:max-h-[calc(100vh-96px)] sm:w-[380px] sm:rounded-2xl sm:border sm:border-[#DBE8F6] sm:shadow-[0_20px_60px_rgba(15,61,126,0.28)]"
        >
          {/* 헤더 */}
          <div className="flex flex-none items-center gap-2.5 bg-gradient-to-r from-[#16345E] via-[#1E4B8F] to-[#2B7FD4] px-4 py-3 text-white">
            <span
              className="flex h-9 w-9 flex-none items-center justify-center rounded-full border border-white/25 bg-gradient-to-br from-[#F79332] to-[#FFB65C] shadow-inner"
              aria-hidden="true"
            >
              <Sprout className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 id="hope-chat-title" className="flex items-center gap-1.5 text-[15px] font-bold leading-tight">
                {HOPE.name}
                <span className="rounded-full bg-white/15 px-1.5 py-0.5 text-[10px] font-semibold text-white/90">
                  AI 안내 도우미
                </span>
              </h2>
              <p className="truncate text-[11.5px] text-white/80">
                S&J희망나눔 · 24시간 안내 · {HOPE.phone}
              </p>
            </div>
            <div className="ml-auto flex flex-none items-center gap-1">
              <button
                type="button"
                onClick={resetChat}
                aria-label="대화 새로 시작"
                title="대화 새로 시작"
                className="rounded-lg p-2 text-white/85 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={closeWidget}
                aria-label="채팅 닫기"
                className="rounded-lg p-2 text-white/85 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {view === "chat" ? (
            <>
              {/* 메시지 영역 */}
              <div
                ref={scrollRef}
                aria-live="polite"
                aria-label="대화 내용"
                className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3"
              >
                {messages.map((m) => {
                  if (m.role === "note") {
                    return (
                      <div key={m.id} className="flex justify-center">
                        <p className="max-w-[92%] rounded-xl border border-[#DBE8F6] bg-white/80 px-3 py-1.5 text-center text-[11px] leading-relaxed text-[#5B7396]">
                          {m.text}
                        </p>
                      </div>
                    );
                  }
                  if (m.role === "user") {
                    return (
                      <div key={m.id} className="flex justify-end">
                        <div className="max-w-[86%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[#1F6FEB] px-3.5 py-2 text-[13.5px] leading-relaxed text-white shadow-sm">
                          <span className="sr-only">방문자: </span>
                          {m.text}
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={m.id} className="flex items-start gap-2">
                      <span
                        className="mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full bg-gradient-to-br from-[#F79332] to-[#FFB65C] text-white"
                        aria-hidden="true"
                      >
                        <Sprout className="h-4 w-4" />
                      </span>
                      <div className="max-w-[calc(100%-36px)]">
                        <div className="whitespace-pre-wrap break-words rounded-2xl rounded-bl-md border border-[#DBE8F6] bg-white px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[#13294B] shadow-sm">
                          <span className="sr-only">희망이: </span>
                          {m.text}
                        </div>
                        {m.actions && m.actions.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {m.actions.map((a, i) => (
                              <MessageActionButton key={`${m.id}-${i}`} action={a} onInquiry={openInquiry} />
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}

                {busy && (
                  <div className="flex items-start gap-2" role="status" aria-label="답변 작성 중">
                    <span
                      className="mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full bg-gradient-to-br from-[#F79332] to-[#FFB65C] text-white"
                      aria-hidden="true"
                    >
                      <Sprout className="h-4 w-4" />
                    </span>
                    <div className="flex items-center gap-1 rounded-2xl rounded-bl-md border border-[#DBE8F6] bg-white px-3.5 py-3 shadow-sm">
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#7B8EA8] motion-reduce:animate-none" />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#7B8EA8] [animation-delay:120ms] motion-reduce:animate-none" />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#7B8EA8] [animation-delay:240ms] motion-reduce:animate-none" />
                    </div>
                  </div>
                )}
              </div>

              {/* 빠른 질문 칩 4종 */}
              <div className="flex flex-none gap-1.5 overflow-x-auto px-3 pb-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="빠른 질문">
                {QUICK_REPLIES.map((q) => (
                  <button
                    key={q.label}
                    type="button"
                    disabled={busy}
                    onClick={() => void ask(q.text)}
                    className="flex-none rounded-full border border-[#bcdcff] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#1656B4] transition-colors hover:bg-[#F2F9FF] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FEB]"
                  >
                    {q.label}
                  </button>
                ))}
              </div>

              {/* 민감정보 입력 금지 상시 안내 */}
              <p className="mx-3 mb-1.5 flex flex-none items-start gap-1.5 rounded-lg border border-[#FFE0B2] bg-[#FFF7E8] px-2.5 py-1.5 text-[11.5px] leading-snug text-[#7A4A0B]">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 flex-none" aria-hidden="true" />
                주민등록번호·계좌번호·카드번호 등 민감한 개인정보는 입력하지 마세요.
              </p>

              {/* 입력 */}
              <div className="flex-none border-t border-[#DBE8F6] bg-white px-3 pb-[max(0.6rem,env(safe-area-inset-bottom))] pt-2">
                <div className="flex items-end gap-2">
                  <textarea
                    ref={inputRef}
                    value={input}
                    rows={1}
                    maxLength={HOPE.maxInputChars}
                    onChange={(e) => {
                      setInput(e.target.value);
                      handleTextareaGrow(e.target);
                    }}
                    onKeyDown={handleInputKeys}
                    placeholder="질문을 입력해 주세요 (최대 500자)"
                    aria-label="질문 입력"
                    className="min-h-[40px] max-h-[96px] flex-1 resize-none rounded-xl border border-[#DBE8F6] bg-[#F7FBFF] px-3 py-2 text-[13.5px] text-[#13294B] placeholder:text-[#8FA3BD] focus:border-[#1F6FEB] focus:outline-none focus:ring-2 focus:ring-[#1F6FEB]/20"
                  />
                  <button
                    type="button"
                    disabled={busy || input.trim().length === 0}
                    onClick={() => void ask(input)}
                    aria-label="질문 보내기"
                    className="flex h-10 w-10 flex-none items-center justify-center rounded-xl bg-[#1F6FEB] text-white transition-colors hover:bg-[#1859C9] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FEB] focus-visible:ring-offset-2"
                  >
                    <Send className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={openInquiry}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#bcdcff] bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-[#1656B4] transition-colors hover:bg-[#F2F9FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FEB]"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    상담·문의 접수
                  </button>
                  <span className="flex items-center gap-2 text-[10.5px] text-[#7B8EA8]">
                    <span aria-live="off">
                      {input.length} / {HOPE.maxInputChars}
                    </span>
                    <a href={HOPE.phoneTel} className="font-semibold text-[#1656B4] hover:underline">
                      전화 {HOPE.phone}
                    </a>
                  </span>
                </div>
              </div>
            </>
          ) : (
            /* 상담·문의 접수 화면 */
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              <div className="mb-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setView("chat")}
                  className="inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-[12px] font-semibold text-[#1656B4] hover:bg-[#E3F3FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FEB]"
                >
                  ← 대화로 돌아가기
                </button>
                <h3 className="ml-auto text-[13.5px] font-bold text-[#13294B]">상담·문의 접수</h3>
              </div>

              {receipt ? (
                <div className="rounded-2xl border border-[#BFE8D2] bg-white p-4 shadow-sm">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-[#E7F7EE] text-[#1C9B64]" aria-hidden="true">
                      ✓
                    </span>
                    <div>
                      <p className="text-[14px] font-bold text-[#13294B]">문의가 접수되었어요</p>
                      <p className="text-[11.5px] text-[#5B7396]">
                        {formatReceiptTime(receipt.submittedAt)} · {receipt.category}
                      </p>
                    </div>
                  </div>
                  <p className="mt-3 text-[12.5px] leading-relaxed text-[#41587A]">
                    확인 후 남겨 주신 연락처로 담당자가 연락드려요. 급한 문의는 전화 {HOPE.phone}로 연락해 주세요.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setReceipt(null)}
                      className="rounded-full bg-[#1F6FEB] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#1859C9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FEB] focus-visible:ring-offset-1"
                    >
                      새 문의 작성
                    </button>
                    <button
                      type="button"
                      onClick={() => setView("chat")}
                      className="rounded-full border border-[#BCDCFF] bg-white px-3 py-1.5 text-[11.5px] font-semibold text-[#1656B4] hover:bg-[#F2F9FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FEB] focus-visible:ring-offset-1"
                    >
                      대화로 돌아가기
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} noValidate className="space-y-3">
                  <p className="flex items-start gap-1.5 rounded-lg border border-[#FFE0B2] bg-[#FFF7E8] px-2.5 py-1.5 text-[11.5px] leading-snug text-[#7A4A0B]">
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 flex-none" aria-hidden="true" />
                    주민등록번호·계좌번호·카드번호 등 민감한 개인정보는 입력하지 마세요.
                  </p>

                  {/* honeypot (사람에게는 보이지 않음) */}
                  <div className="absolute left-[-9999px] top-auto h-px w-px overflow-hidden" aria-hidden="true">
                    <label htmlFor="hope-website">website</label>
                    <input
                      id="hope-website"
                      name="website"
                      type="text"
                      tabIndex={-1}
                      autoComplete="off"
                      value={form.website}
                      onChange={(e) => updateForm("website", e.target.value)}
                    />
                  </div>

                  <div>
                    <label htmlFor="hope-name" className="mb-1 block text-[12px] font-semibold text-[#13294B]">
                      이름 <span className="text-[#D94141]">*</span>
                    </label>
                    <input
                      ref={nameRef}
                      id="hope-name"
                      type="text"
                      maxLength={50}
                      value={form.name}
                      onChange={(e) => updateForm("name", e.target.value)}
                      placeholder="홍길동"
                      aria-invalid={!!errors.name}
                      aria-describedby={errors.name ? "hope-name-err" : undefined}
                      className={`w-full rounded-xl border bg-white px-3 py-2 text-[13px] text-[#13294B] placeholder:text-[#8FA3BD] focus:outline-none focus:ring-2 focus:ring-[#1F6FEB]/20 ${
                        errors.name ? "border-[#D94141]" : "border-[#DBE8F6] focus:border-[#1F6FEB]"
                      }`}
                    />
                    {errors.name && (
                      <p id="hope-name-err" className="mt-1 text-[11px] text-[#D94141]">
                        {errors.name}
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="hope-contact" className="mb-1 block text-[12px] font-semibold text-[#13294B]">
                      연락처 <span className="text-[#D94141]">*</span>
                    </label>
                    <input
                      id="hope-contact"
                      type="text"
                      maxLength={100}
                      value={form.contact}
                      onChange={(e) => updateForm("contact", e.target.value)}
                      placeholder="예: 010-0000-0000 또는 메일 주소"
                      aria-invalid={!!errors.contact}
                      aria-describedby={errors.contact ? "hope-contact-err" : undefined}
                      className={`w-full rounded-xl border bg-white px-3 py-2 text-[13px] text-[#13294B] placeholder:text-[#8FA3BD] focus:outline-none focus:ring-2 focus:ring-[#1F6FEB]/20 ${
                        errors.contact ? "border-[#D94141]" : "border-[#DBE8F6] focus:border-[#1F6FEB]"
                      }`}
                    />
                    {errors.contact && (
                      <p id="hope-contact-err" className="mt-1 text-[11px] text-[#D94141]">
                        {errors.contact}
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="hope-category" className="mb-1 block text-[12px] font-semibold text-[#13294B]">
                      문의 유형 <span className="text-[#D94141]">*</span>
                    </label>
                    <select
                      id="hope-category"
                      value={form.category}
                      onChange={(e) => updateForm("category", e.target.value as InquiryCategory)}
                      className="w-full rounded-xl border border-[#DBE8F6] bg-white px-3 py-2 text-[13px] text-[#13294B] focus:border-[#1F6FEB] focus:outline-none focus:ring-2 focus:ring-[#1F6FEB]/20"
                    >
                      {INQUIRY_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="hope-message" className="mb-1 block text-[12px] font-semibold text-[#13294B]">
                      문의 내용 <span className="text-[#D94141]">*</span>
                    </label>
                    <textarea
                      id="hope-message"
                      rows={4}
                      maxLength={2000}
                      value={form.message}
                      onChange={(e) => updateForm("message", e.target.value)}
                      placeholder="문의 내용을 입력해 주세요 (5자 이상)"
                      aria-invalid={!!errors.message}
                      aria-describedby={errors.message ? "hope-message-err" : undefined}
                      className={`w-full resize-none rounded-xl border bg-white px-3 py-2 text-[13px] leading-relaxed text-[#13294B] placeholder:text-[#8FA3BD] focus:outline-none focus:ring-2 focus:ring-[#1F6FEB]/20 ${
                        errors.message ? "border-[#D94141]" : "border-[#DBE8F6] focus:border-[#1F6FEB]"
                      }`}
                    />
                    <div className="mt-0.5 flex justify-between text-[10.5px] text-[#7B8EA8]">
                      <span id="hope-message-err" className="text-[#D94141]">
                        {errors.message}
                      </span>
                      <span>{form.message.length} / 2000</span>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="hope-consent"
                      className="flex cursor-pointer items-start gap-2 rounded-xl border border-[#DBE8F6] bg-white px-3 py-2.5"
                    >
                      <input
                        id="hope-consent"
                        type="checkbox"
                        checked={form.consent}
                        onChange={(e) => updateForm("consent", e.target.checked)}
                        aria-invalid={!!errors.consent}
                        className="mt-0.5 h-4 w-4 flex-none accent-[#1F6FEB]"
                      />
                      <span className="text-[11.5px] leading-relaxed text-[#41587A]">
                        <strong className="text-[#13294B]">[필수] 개인정보 수집·이용 동의</strong>
                        <br />
                        S&J희망나눔은 상담·문의 응대를 위해 이름, 연락처, 문의 내용을 수집·이용합니다. 동의를 거부하실 수
                        있으나 이 경우 문의 접수가 제한됩니다.
                      </span>
                    </label>
                    {errors.consent && <p className="mt-1 text-[11px] text-[#D94141]">{errors.consent}</p>}
                  </div>

                  {submitError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-[#FFD0C7] bg-[#FFF4F1] px-3 py-2.5 text-[11.5px] leading-relaxed text-[#8A2B1C]"
                    >
                      <p>{submitError}</p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <a
                          href={HOPE.phoneTel}
                          className="inline-flex items-center gap-1 rounded-full border border-[#bcdcff] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#1656B4]"
                        >
                          <Phone className="h-3 w-3" aria-hidden="true" />
                          전화 {HOPE.phone}
                        </a>
                        <a
                          href={`mailto:${HOPE.email}`}
                          className="inline-flex items-center gap-1 rounded-full border border-[#bcdcff] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#1656B4]"
                        >
                          <Mail className="h-3 w-3" aria-hidden="true" />
                          {HOPE.email}
                        </a>
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full rounded-xl bg-[#1F6FEB] px-4 py-2.5 text-[13.5px] font-bold text-white transition-colors hover:bg-[#1859C9] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6FEB] focus-visible:ring-offset-2"
                  >
                    {submitting ? "접수 중..." : "상담·문의 접수하기"}
                  </button>

                  <p className="flex items-start gap-1.5 text-[10.5px] leading-relaxed text-[#7B8EA8]">
                    <Info className="mt-0.5 h-3 w-3 flex-none" aria-hidden="true" />
                    AI가 자동으로 안내하며, 접수된 문의는 담당자가 확인합니다. 급한 문의는 {HOPE.phone}로 전화해 주세요.
                  </p>
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
