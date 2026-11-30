"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useRegister } from "../hooks/use-auth";
import {
  buildRegisterSchema,
  type RegisterFormData,
} from "../schemas/auth.schema";

type Method = "email" | "phone";

export function RegisterForm() {
  const [method, setMethod] = useState<Method>("email");
  const registerMutation = useRegister();
  const t = useTranslations("auth");
  const locale = useLocale();
  const defaultLocale: "es" | "pt-BR" = locale === "pt-BR" ? "pt-BR" : "es";

  const schema = useMemo(
    () =>
      buildRegisterSchema({
        emailMismatch: t("register.emailMismatch"),
        passwordMismatch: t("register.passwordMismatch"),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<RegisterFormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      email: "",
      confirmEmail: "",
      phone: "",
      password: "",
      confirmPassword: "",
      name: "",
      locale: defaultLocale,
      ocrConsent: false,
    },
  });

  function onSubmit(data: RegisterFormData) {
    const payload = {
      ...(method === "email"
        ? { email: data.email }
        : { phone: data.phone }),
      password: data.password,
      name: data.name || undefined,
      locale: data.locale ?? defaultLocale,
      ocrConsent: data.ocrConsent ?? false,
    };
    registerMutation.mutate(payload);
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div className="flex gap-2 rounded-pill bg-surface p-1">
        {(["email", "phone"] as Method[]).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => {
              setMethod(m);
              if (m === "phone") {
                setValue("email", "");
                setValue("confirmEmail", "");
              } else {
                setValue("phone", "");
              }
            }}
            className={`flex-1 rounded-pill py-2 text-sm font-medium transition-colors cursor-pointer ${
              method === m
                ? "bg-cesta-green text-white"
                : "text-muted hover:text-ink"
            }`}
          >
            {m === "email" ? t("methodEmail") : t("methodPhone")}
          </button>
        ))}
      </div>

      {method === "email" ? (
        <>
          <div>
            <Label htmlFor="email">{t("register.emailLabel")}</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              placeholder={t("register.emailPlaceholder")}
              {...register("email")}
            />
            <FieldError message={errors.email?.message} />
          </div>
          <div>
            <Label htmlFor="confirmEmail">
              {t("register.emailConfirmLabel")}
            </Label>
            <Input
              id="confirmEmail"
              type="email"
              autoComplete="off"
              placeholder={t("register.emailPlaceholder")}
              {...register("confirmEmail")}
            />
            <FieldError message={errors.confirmEmail?.message} />
          </div>
        </>
      ) : (
        <div>
          <Label htmlFor="phone">{t("register.phoneLabel")}</Label>
          <Input
            id="phone"
            type="tel"
            autoComplete="tel"
            placeholder={t("register.phonePlaceholder")}
            {...register("phone")}
          />
          <FieldError message={errors.phone?.message} />
        </div>
      )}

      <div>
        <Label htmlFor="name">{t("register.nameLabel")}</Label>
        <Input
          id="name"
          type="text"
          autoComplete="name"
          {...register("name")}
        />
        <FieldError message={errors.name?.message} />
      </div>

      <div>
        <Label htmlFor="password">{t("register.passwordLabel")}</Label>
        <Input
          id="password"
          type="password"
          autoComplete="new-password"
          placeholder={t("register.passwordPlaceholder")}
          {...register("password")}
        />
        <FieldError message={errors.password?.message} />
      </div>

      <div>
        <Label htmlFor="confirmPassword">
          {t("register.passwordConfirmLabel")}
        </Label>
        <Input
          id="confirmPassword"
          type="password"
          autoComplete="off"
          placeholder={t("register.passwordPlaceholder")}
          {...register("confirmPassword")}
        />
        <FieldError message={errors.confirmPassword?.message} />
      </div>

      {/* Sprint 254 (ADR 0057) — GDPR consentimento OCR.space opcional
         no register. Unchecked: user pode consentir depois em /perfil
         (upload /gastos bloqueado até lá). */}
      <div className="rounded-md border border-border bg-surface p-3">
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            {...register("ocrConsent")}
            className="mt-1 h-4 w-4 cursor-pointer accent-cesta-green"
          />
          <span className="text-muted">
            {t("register.ocrConsentLabel")}{" "}
            <Link
              href="/politica-privacidade#ocr"
              className="text-cesta-green underline"
            >
              {t("register.ocrConsentLink")}
            </Link>
          </span>
        </label>
      </div>

      <Button
        type="submit"
        className="w-full"
        disabled={registerMutation.isPending}
      >
        {registerMutation.isPending && (
          <Loader2 className="h-4 w-4 animate-spin" />
        )}
        {t("register.submit")}
      </Button>

      <p className="text-center text-sm text-muted">
        {t("register.hasAccount")}{" "}
        <Link href="/login" className="text-cesta-green font-medium">
          {t("register.login")}
        </Link>
      </p>
    </form>
  );
}
