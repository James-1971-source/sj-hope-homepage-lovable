-- ─────────────────────────────────────────────────────────────
-- S&J희망나눔 홈페이지 AI 안내 도우미 '희망이' — 상담·문의 접수 테이블
-- 초안 (PR 포함용). 배포 시 Supabase Dashboard > SQL Editor 에서 실행하거나
-- `supabase db push` 로 적용한다. 이 마이그레이션은 DB에 직접 적용하지 않았다.
-- ─────────────────────────────────────────────────────────────

create table if not exists public.chatbot_inquiries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  category text not null
    check (category in ('후원 문의', '교육 프로그램', '재능기부·자원봉사', '기관 협력·제휴', '기타')),
  name text not null check (char_length(name) between 1 and 50),
  contact text not null check (char_length(contact) between 3 and 100),
  message text not null check (char_length(message) between 5 and 2000),
  consent_checked boolean not null default false check (consent_checked = true),
  consent_text_version text not null default 'v1',
  status text not null default 'new'
    check (status in ('new', 'in_progress', 'done', 'spam')),
  memo text,
  assignee text,
  source text not null default 'homepage_chatbot',
  page_url text
);

comment on table public.chatbot_inquiries is 'S&J희망나눔 홈페이지 AI 챗봇 상담·문의 접수';
comment on column public.chatbot_inquiries.status is 'new=신규, in_progress=처리중, done=처리완료, spam=스팸';
comment on column public.chatbot_inquiries.consent_text_version is '동의 고지문 버전(문구 변경 시 올림)';
comment on column public.chatbot_inquiries.memo is '담당자 내부 메모(방문자에게 노출 금지)';

create index if not exists chatbot_inquiries_created_at_idx
  on public.chatbot_inquiries (created_at desc);
create index if not exists chatbot_inquiries_status_idx
  on public.chatbot_inquiries (status);

-- updated_at 자동 갱신 (기존 마이그레이션의 public.update_updated_at_column() 재사용)
drop trigger if exists update_chatbot_inquiries_updated_at on public.chatbot_inquiries;
create trigger update_chatbot_inquiries_updated_at
  before update on public.chatbot_inquiries
  for each row execute function public.update_updated_at_column();

-- ── RLS: 켜고, 정책은 최소 권한만 ─────────────────────────────
alter table public.chatbot_inquiries enable row level security;

-- 기본 권한 회수(anon/authenticated 에 넓은 권한이 남지 않게)
revoke all on table public.chatbot_inquiries from anon, authenticated;

-- ① anon(홈페이지 위젯): INSERT 만 허용.
--    컬럼 단위 권한이라 status·memo·assignee·id·created_at 등은 anon 이 조작할 수 없다.
--    (권장 구조는 Edge Function 이 service_role 로 INSERT 하는 것이고,
--     위젯이 anon 키로 직접 INSERT 하는 대안 구성에서도 이 최소 권한으로 동작한다.)
grant insert (category, name, contact, message, consent_checked, consent_text_version, page_url, source)
  on table public.chatbot_inquiries to anon;

create policy "anon_insert_chatbot_inquiry_only"
  on public.chatbot_inquiries
  for insert
  to anon
  with check (consent_checked = true);

-- ② anon SELECT/UPDATE/DELETE 정책은 만들지 않는다 → 전부 차단(문의 원문 유출 방지)

-- ③ 관리자(authenticated + public.is_admin()): 조회·수정·삭제 허용
--    기존 contact_messages 등과 같은 public.is_admin() 패턴을 따른다.
create policy "Admins can view chatbot inquiries"
  on public.chatbot_inquiries
  for select
  to authenticated
  using (public.is_admin());

create policy "Admins can update chatbot inquiries"
  on public.chatbot_inquiries
  for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy "Admins can delete chatbot inquiries"
  on public.chatbot_inquiries
  for delete
  to authenticated
  using (public.is_admin());

grant select, update, delete on table public.chatbot_inquiries to authenticated;
