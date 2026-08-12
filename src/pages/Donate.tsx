import { Link } from "react-router-dom";
import Layout from "@/components/layout/Layout";
import { Button } from "@/components/ui/button";
import { ChevronRight, Heart, CreditCard, Building, Check } from "lucide-react";
import { useSiteSettings } from "@/hooks/useSiteSettings";

const HAPPY_NANUM_URL = "http://www.ihappynanum.com/Nanum/B/H5LPGK6KWT";

export default function Donate() {
  const { settings } = useSiteSettings();


  return (
    <Layout>
      {/* Page Header */}
      <section className="bg-secondary py-16 md:py-20">
        <div className="container-wide">
          <div className="flex items-center gap-2 text-secondary-foreground/70 text-sm mb-4">
            <Link to="/" className="hover:text-secondary-foreground">홈</Link>
            <ChevronRight className="h-4 w-4" />
            <span>후원하기</span>
          </div>
          <h1 className="text-3xl md:text-4xl lg:text-5xl font-bold text-secondary-foreground">
            후원하기
          </h1>
          <p className="mt-4 text-lg text-secondary-foreground/80 max-w-2xl">
            청소년들의 밝은 미래를 위한 여러분의 따뜻한 마음이 필요합니다.
          </p>
        </div>
      </section>

      <section className="section-padding">
        <div className="container-wide">
          <div className="grid lg:grid-cols-5 gap-12">
            {/* Happy Nanum CTA */}
            <div className="lg:col-span-3">
              <div className="card-warm text-center py-12">
                <Heart className="h-10 w-10 text-primary mx-auto mb-4" />
                <h3 className="text-xl font-bold text-foreground mb-3">온라인 후원 신청</h3>
                <p className="text-muted-foreground mb-8 leading-relaxed">
                  아래 버튼을 클릭하시면 후원 신청 페이지(해피나눔)로 이동합니다.<br />
                  안내에 따라 정보를 입력하시면 후원 신청이 완료됩니다.
                </p>
                <Button variant="cta" className="w-full sm:w-auto px-10" asChild>
                  <a href={HAPPY_NANUM_URL} target="_blank" rel="noopener noreferrer">
                    <Heart className="h-5 w-5" />
                    후원 신청하기
                  </a>
                </Button>
              </div>
            </div>


            {/* Sidebar */}
            <div className="lg:col-span-2 space-y-6">
              {/* Account Info */}
              <div className="card-warm bg-warm-orange-light">
                <h3 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
                  <Building className="h-5 w-5 text-primary" />
                  계좌 안내
                </h3>
                <div className="space-y-3">
                  <div>
                    <p className="text-sm text-muted-foreground">은행</p>
                    <p className="font-semibold text-foreground">{settings.donate_bank_name}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">계좌번호</p>
                    <p className="font-semibold text-foreground">{settings.donate_account_number}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">예금주</p>
                    <p className="font-semibold text-foreground">{settings.donate_account_holder}</p>
                  </div>
                </div>
              </div>

              {/* Benefits */}
              <div className="card-warm">
                <h3 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
                  <CreditCard className="h-5 w-5 text-primary" />
                  후원 혜택
                </h3>
                <ul className="space-y-3">
                  {settings.donate_benefits.split('\n').filter(Boolean).map((benefit) => (
                    <li key={benefit} className="flex items-start gap-2">
                      <Check className="h-5 w-5 text-success flex-shrink-0 mt-0.5" />
                      <span className="text-muted-foreground">{benefit}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Usage */}
              <div className="card-warm">
                <h3 className="text-lg font-bold text-foreground mb-4">
                  후원금 사용처
                </h3>
                <ul className="space-y-2 text-muted-foreground">
                  {settings.donate_usage.split('\n').filter(Boolean).map((item) => (
                    <li key={item}>• {item}</li>
                  ))}
                </ul>
              </div>

              {/* Contact */}
              <div className="card-warm">
                <h3 className="text-lg font-bold text-foreground mb-4">
                  문의
                </h3>
                <p className="text-muted-foreground mb-2">
                  후원 관련 문의사항이 있으시면 연락해 주세요.
                </p>
                <p className="font-semibold text-foreground">{settings.donate_contact_phone}</p>
                <p className="text-muted-foreground">{settings.donate_contact_email}</p>
              </div>
            </div>
          </div>
        </div>
      </section>
    </Layout>
  );
}
