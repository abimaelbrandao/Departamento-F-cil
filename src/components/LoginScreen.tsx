import React, { useState, useRef, useEffect } from 'react';
import {
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  updateProfile,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  ConfirmationResult,
} from 'firebase/auth';
import { auth, googleProvider } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../utils/theme';
import {
  Mail,
  Phone,
  Lock,
  User,
  Eye,
  EyeOff,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Sun,
  Moon,
  Monitor,
  KeyRound,
  Receipt,
  CalendarCheck,
  FileCheck2,
  Copy,
  Check,
} from 'lucide-react';
import firebaseConfig from '../../firebase-applet-config.json';

type AuthMode = 'login' | 'register';
type AuthMethod = 'email' | 'phone';

function formatarTelefoneBrInput(valor: string): string {
  const digits = valor.replace(/\D/g, '').slice(0, 11);
  if (digits.length === 0) return '';
  if (digits.length <= 2) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7, 11)}`;
}

function normalizarDdi(ddi: string): string {
  const digits = ddi.replace(/\D/g, '').slice(0, 4);
  return digits ? `+${digits}` : '+55';
}

function traduzirErroAuth(error: unknown): { mensagem: string; mostrarGuiaProvedor?: 'email' | 'phone' | 'google' } {
  const errObj = error as { code?: string; message?: string };
  const code = errObj?.code || '';

  switch (code) {
    case 'auth/operation-not-allowed':
      return {
        mensagem:
          'Este método de autenticação ainda não está habilitado no projeto Firebase. Ative-o no Firebase Console em Authentication > Método de login.',
        mostrarGuiaProvedor: 'email',
      };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return { mensagem: 'O login com o Gmail foi cancelado antes da conclusão.' };
    case 'auth/popup-blocked':
      return {
        mensagem:
          'O navegador bloqueou a janela do Google. Permita pop-ups para este site e tente novamente.',
      };
    case 'auth/unauthorized-domain':
      return {
        mensagem:
          'Este domínio ainda não está autorizado no Firebase Authentication. Copie o domínio abaixo e adicione em Authentication > Configurações > Domínios autorizados no Firebase Console.',
      };
    case 'auth/invalid-email':
      return { mensagem: 'O endereço de e-mail informado é inválido.' };
    case 'auth/user-disabled':
      return { mensagem: 'Esta conta foi desativada. Entre em contato com o administrador.' };
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return { mensagem: 'E-mail ou senha incorretos. Verifique seus dados e tente novamente.' };
    case 'auth/email-already-in-use':
      return {
        mensagem:
          'Já existe uma conta cadastrada com este e-mail. Alterne para "Entrar" ou redefina sua senha.',
      };
    case 'auth/weak-password':
      return { mensagem: 'A senha precisa ter pelo menos 6 caracteres.' };
    case 'auth/too-many-requests':
      return {
        mensagem: 'Muitas tentativas seguidas. Aguarde alguns minutos antes de tentar novamente.',
      };
    case 'auth/invalid-phone-number':
      return {
        mensagem:
          'Número de telefone inválido. Informe DDD + número completo (ex: (11) 99999-9999).',
      };
    case 'auth/missing-phone-number':
      return { mensagem: 'Informe seu número de telefone para receber o código SMS.' };
    case 'auth/invalid-verification-code':
      return { mensagem: 'Código SMS incorreto. Confira os 6 dígitos enviados para o seu celular.' };
    case 'auth/code-expired':
      return { mensagem: 'O código SMS expirou. Solicite um novo código.' };
    case 'auth/captcha-check-failed':
      return { mensagem: 'Falha na verificação de segurança (reCAPTCHA). Tente novamente.' };
    case 'auth/network-request-failed':
      return { mensagem: 'Falha de conexão com a internet. Verifique sua rede e tente novamente.' };
    default:
      return {
        mensagem: errObj?.message || 'Não foi possível concluir a autenticação. Tente novamente.',
      };
  }
}

export function LoginScreen() {
  const { syncUserProfile } = useAuth();
  const { theme, setTheme } = useTheme();

  const [mode, setMode] = useState<AuthMode>('login');
  const [method, setMethod] = useState<AuthMethod>('email');

  // Campos comuns / E-mail
  const [nome, setNome] = useState('');
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [confirmarSenha, setConfirmarSenha] = useState('');
  const [mostrarSenha, setMostrarSenha] = useState(false);
  const [modoRecuperarSenha, setModoRecuperarSenha] = useState(false);

  // Campos Telefone (SMS)
  const [ddi, setDdi] = useState('+55');
  const [telefone, setTelefone] = useState('');
  const [codigoSms, setCodigoSms] = useState('');
  const [confirmationResult, setConfirmationResult] = useState<ConfirmationResult | null>(null);
  const [telefoneEnviadoE164, setTelefoneEnviadoE164] = useState('');

  // Estados de feedback
  const [carregandoGoogle, setCarregandoGoogle] = useState(false);
  const [carregandoSubmit, setCarregandoSubmit] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [avisoProvedor, setAvisoProvedor] = useState(false);
  const [avisoDominio, setAvisoDominio] = useState(false);
  const [dominioCopiado, setDominioCopiado] = useState(false);
  const [sucessoMsg, setSucessoMsg] = useState<string | null>(null);

  const recaptchaVerifierRef = useRef<RecaptchaVerifier | null>(null);
  const recaptchaContainerRef = useRef<HTMLDivElement | null>(null);

  const limparRecaptcha = () => {
    if (recaptchaVerifierRef.current) {
      try {
        recaptchaVerifierRef.current.clear();
      } catch {
        // Ignora erro ao limpar widget já desmontado
      }
      recaptchaVerifierRef.current = null;
    }
    if (recaptchaContainerRef.current) {
      recaptchaContainerRef.current.innerHTML = '';
    }
  };

  useEffect(() => {
    return () => {
      limparRecaptcha();
    };
  }, []);

  const limparMensagens = () => {
    setErro(null);
    setAvisoProvedor(false);
    setAvisoDominio(false);
    setDominioCopiado(false);
    setSucessoMsg(null);
  };

  const tratarErroFirebase = (err: unknown) => {
    const code = (err as { code?: string })?.code;
    const tratado = traduzirErroAuth(err);
    setErro(tratado.mensagem);
    if (code === 'auth/operation-not-allowed') {
      setAvisoProvedor(true);
    }
    if (code === 'auth/unauthorized-domain') {
      setAvisoDominio(true);
    }
  };

  const dominioAtual = typeof window !== 'undefined' ? window.location.hostname : '';

  const handleCopiarDominio = async () => {
    if (!dominioAtual) return;
    try {
      await navigator.clipboard.writeText(dominioAtual);
      setDominioCopiado(true);
      setTimeout(() => setDominioCopiado(false), 2500);
    } catch {
      // Clipboard indisponível
    }
  };

  const handleTrocarModo = (novoModo: AuthMode) => {
    setMode(novoModo);
    setModoRecuperarSenha(false);
    limparMensagens();
  };

  const handleTrocarMetodo = (novoMetodo: AuthMethod) => {
    setMethod(novoMetodo);
    setModoRecuperarSenha(false);
    limparMensagens();
  };

  const handleLoginGoogle = async () => {
    limparMensagens();
    setCarregandoGoogle(true);
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      await syncUserProfile(credential.user);
    } catch (err) {
      tratarErroFirebase(err);
    } finally {
      setCarregandoGoogle(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    limparMensagens();

    const emailLimpo = email.trim();
    if (!emailLimpo) {
      setErro('Informe o endereço de e-mail.');
      return;
    }

    if (modoRecuperarSenha) {
      setCarregandoSubmit(true);
      try {
        await sendPasswordResetEmail(auth, emailLimpo);
        setSucessoMsg(
          `Enviamos um link de redefinição de senha para ${emailLimpo}. Verifique sua caixa de entrada e spam.`
        );
        setModoRecuperarSenha(false);
      } catch (err) {
        tratarErroFirebase(err);
      } finally {
        setCarregandoSubmit(false);
      }
      return;
    }

    if (senha.length < 6) {
      setErro('A senha deve conter no mínimo 6 caracteres.');
      return;
    }

    if (mode === 'register') {
      const nomeLimpo = nome.trim();
      if (!nomeLimpo) {
        setErro('Informe seu nome completo para concluir o cadastro.');
        return;
      }
      if (senha !== confirmarSenha) {
        setErro('As senhas digitadas não conferem.');
        return;
      }

      setCarregandoSubmit(true);
      try {
        const credential = await createUserWithEmailAndPassword(auth, emailLimpo, senha);
        await updateProfile(credential.user, {
          displayName: nomeLimpo.slice(0, 120),
        });
        await syncUserProfile(credential.user, nomeLimpo.slice(0, 120));
      } catch (err) {
        tratarErroFirebase(err);
      } finally {
        setCarregandoSubmit(false);
      }
    } else {
      setCarregandoSubmit(true);
      try {
        const credential = await signInWithEmailAndPassword(auth, emailLimpo, senha);
        await syncUserProfile(credential.user);
      } catch (err) {
        tratarErroFirebase(err);
      } finally {
        setCarregandoSubmit(false);
      }
    }
  };

  const handleEnviarSms = async (e: React.FormEvent) => {
    e.preventDefault();
    limparMensagens();

    if (mode === 'register' && !nome.trim()) {
      setErro('Informe seu nome completo para criar o cadastro com telefone.');
      return;
    }

    const ddiLimpo = normalizarDdi(ddi);
    const numeroDigitos = telefone.replace(/\D/g, '');
    if (numeroDigitos.length < 10) {
      setErro('Informe o DDD e o número de celular completo.');
      return;
    }

    const numeroE164 = `${ddiLimpo}${numeroDigitos}`;
    setCarregandoSubmit(true);

    try {
      limparRecaptcha();
      if (!recaptchaContainerRef.current) {
        throw new Error('Contêiner de verificação reCAPTCHA indisponível.');
      }

      const verifier = new RecaptchaVerifier(auth, recaptchaContainerRef.current, {
        size: 'invisible',
      });
      recaptchaVerifierRef.current = verifier;

      const result = await signInWithPhoneNumber(auth, numeroE164, verifier);
      setConfirmationResult(result);
      setTelefoneEnviadoE164(numeroE164);
      setCodigoSms('');
      setSucessoMsg(`Código de verificação enviado por SMS para ${numeroE164}.`);
    } catch (err) {
      limparRecaptcha();
      tratarErroFirebase(err);
    } finally {
      setCarregandoSubmit(false);
    }
  };

  const handleConfirmarSms = async (e: React.FormEvent) => {
    e.preventDefault();
    limparMensagens();

    if (!confirmationResult) {
      setErro('Solicite um novo código SMS antes de confirmar.');
      return;
    }

    const codigoLimpo = codigoSms.replace(/\D/g, '');
    if (codigoLimpo.length < 6) {
      setErro('Digite o código completo de 6 dígitos recebido via SMS.');
      return;
    }

    setCarregandoSubmit(true);
    try {
      const credential = await confirmationResult.confirm(codigoLimpo);
      const nomeLimpo = nome.trim();
      if (nomeLimpo) {
        await updateProfile(credential.user, {
          displayName: nomeLimpo.slice(0, 120),
        });
      }
      await syncUserProfile(credential.user, nomeLimpo ? nomeLimpo.slice(0, 120) : undefined);
    } catch (err) {
      tratarErroFirebase(err);
    } finally {
      setCarregandoSubmit(false);
    }
  };

  const proximoTema = () => {
    if (theme === 'light') setTheme('dark');
    else if (theme === 'dark') setTheme('system');
    else setTheme('light');
  };

  return (
    <div className="min-h-screen w-full bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col lg:flex-row font-['Inter','Plus_Jakarta_Sans',sans-serif]">
      {/* Painel Institucional Esquerdo (Desktop) */}
      <div className="hidden lg:flex lg:w-[44%] xl:w-[46%] bg-slate-900 text-white p-10 xl:p-14 flex-col justify-between relative overflow-hidden border-r border-slate-800">
        <div
          className="absolute inset-0 opacity-[0.07] pointer-events-none"
          style={{
            backgroundImage:
              'radial-gradient(circle at 1px 1px, rgba(148, 163, 184, 0.9) 1px, transparent 0)',
            backgroundSize: '28px 28px',
          }}
        />

        <div className="relative z-10 flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-linear-to-br from-blue-500 to-indigo-600 flex items-center justify-center font-black text-lg text-white shadow-md">
            DF
          </div>
          <div>
            <span className="text-sm font-extrabold uppercase tracking-wider text-blue-400 block leading-tight">
              Departamento Fácil
            </span>
            <span className="text-xs text-slate-400">
              Gestão Trabalhista &amp; Folha de Pagamento
            </span>
          </div>
        </div>

        <div className="relative z-10 space-y-8 my-auto py-8 max-w-md">
          <div className="space-y-3">
            <h1 className="text-3xl xl:text-4xl font-extrabold tracking-tight text-white leading-[1.15]">
              Rotinas de Departamento Pessoal com precisão e segurança.
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              Acesse sua área de trabalho para processar folhas mensais de 30 dias, calcular 13º salário, programar férias, homologar rescisões e emitir recibos oficiais.
            </p>
          </div>

          <div className="space-y-3.5 border-t border-slate-800 pt-6">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-slate-800 border border-slate-700 text-blue-400 shrink-0">
                <Receipt className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-bold text-white">Folha Mensal, 13º Salário e Recibos PDF</div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Parcela única, adiantamento de 50%, parcela final e memória analítica.
                </div>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-slate-800 border border-slate-700 text-emerald-400 shrink-0">
                <CalendarCheck className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-bold text-white">Férias, Rescisão TRCT &amp; FGTS Integral</div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Cálculo proporcional pela admissão, férias devidas e simulação de rescisão.
                </div>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-slate-800 border border-slate-700 text-indigo-400 shrink-0">
                <FileCheck2 className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-bold text-white">Acesso Multicanal Protegido</div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Entre com sua conta Gmail, e-mail corporativo ou confirmação via SMS.
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-2 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>Autenticação protegida e sessão criptografada por usuário.</span>
        </div>
      </div>

      {/* Painel Direito de Autenticação */}
      <div className="flex-1 flex flex-col min-h-screen">
        {/* Barra Superior Discreta (Logo mobile + Seletor de Tema) */}
        <div className="px-4 sm:px-8 pt-4 sm:pt-6 flex items-center justify-between">
          <div className="flex lg:hidden items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-linear-to-br from-blue-500 to-indigo-600 flex items-center justify-center font-black text-white shadow-xs">
              DF
            </div>
            <div>
              <span className="text-xs font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400 block leading-tight">
                Departamento Fácil
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Acesso ao Sistema
              </span>
            </div>
          </div>

          <div className="ml-auto">
            <button
              type="button"
              onClick={proximoTema}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              title="Alternar aparência (Claro / Escuro / Sistema)"
            >
              {theme === 'light' ? (
                <Sun className="w-3.5 h-3.5 text-amber-500" />
              ) : theme === 'dark' ? (
                <Moon className="w-3.5 h-3.5 text-blue-400" />
              ) : (
                <Monitor className="w-3.5 h-3.5 text-slate-400" />
              )}
              <span>{theme === 'light' ? 'Claro' : theme === 'dark' ? 'Escuro' : 'Auto'}</span>
            </button>
          </div>
        </div>

        {/* Cartão Único de Login / Cadastro */}
        <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 shadow-lg space-y-6">
            {/* Cabeçalho + Alternador Entrar / Criar Conta */}
            <div className="space-y-4">
              <div>
                <h2 className="text-xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                  {modoRecuperarSenha
                    ? 'Redefinir senha'
                    : mode === 'login'
                    ? 'Acesse sua conta'
                    : 'Crie sua conta'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {modoRecuperarSenha
                    ? 'Informe o e-mail cadastrado para receber o link de redefinição.'
                    : mode === 'login'
                    ? 'Entre com Gmail, e-mail e senha ou número de telefone.'
                    : 'Cadastre-se gratuitamente usando Gmail, e-mail ou telefone.'}
                </p>
              </div>

              {!modoRecuperarSenha && (
                <div className="grid grid-cols-2 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-xl border border-slate-200/80 dark:border-slate-700/60">
                  <button
                    type="button"
                    onClick={() => handleTrocarModo('login')}
                    className={`py-2 text-xs font-bold rounded-lg transition-all ${
                      mode === 'login'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    Entrar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTrocarModo('register')}
                    className={`py-2 text-xs font-bold rounded-lg transition-all ${
                      mode === 'register'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    Criar conta
                  </button>
                </div>
              )}
            </div>

            {/* Alertas de Erro ou Sucesso */}
            {erro && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900/70 text-rose-900 dark:text-rose-200 text-xs space-y-2"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed font-medium">{erro}</span>
                </div>
                {avisoProvedor && (
                  <p className="text-[11px] text-rose-700 dark:text-rose-300 pl-6 leading-relaxed">
                    Dica para o administrador: abra o Console do Firebase &rarr; Authentication &rarr; Método de login e habilite os provedores <strong>E-mail/senha</strong> e <strong>Telefone</strong>.
                  </p>
                )}
                {avisoDominio && dominioAtual && (
                  <div className="pl-6 space-y-2 pt-1">
                    <div className="flex items-center justify-between gap-2 bg-white/80 dark:bg-slate-900/80 border border-rose-200 dark:border-rose-800 rounded-lg px-2.5 py-1.5">
                      <code className="text-[11px] font-mono text-slate-900 dark:text-slate-100 truncate">
                        {dominioAtual}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopiarDominio}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-bold shrink-0 cursor-pointer"
                      >
                        {dominioCopiado ? (
                          <>
                            <Check className="w-3 h-3" />
                            Copiado
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            Copiar
                          </>
                        )}
                      </button>
                    </div>
                    <a
                      href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block text-[11px] font-bold text-rose-800 dark:text-rose-200 underline hover:opacity-80"
                    >
                      Abrir Domínios autorizados no Firebase Console &rarr;
                    </a>
                  </div>
                )}
              </div>
            )}

            {sucessoMsg && (
              <div
                role="status"
                className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900/70 text-emerald-900 dark:text-emerald-200 text-xs flex items-start gap-2.5"
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed font-medium">{sucessoMsg}</span>
              </div>
            )}

            {/* Botão Principal Gmail / Google */}
            {!modoRecuperarSenha && (
              <>
                <button
                  type="button"
                  onClick={handleLoginGoogle}
                  disabled={carregandoGoogle || carregandoSubmit}
                  className="w-full flex items-center justify-center gap-3 py-2.5 px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/80 text-slate-800 dark:text-slate-100 text-xs font-bold transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {carregandoGoogle ? (
                    <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                  ) : (
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#EA4335"
                        d="M12 5.04c1.94 0 3.51.68 4.69 1.77l3.52-3.52C18.08 1.32 15.27 0 12 0 7.31 0 3.25 2.69 1.27 6.61l4.1 3.18C6.35 6.91 8.95 5.04 12 5.04z"
                      />
                      <path
                        fill="#4285F4"
                        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.52-1.14 2.82-2.4 3.68l3.87 3c2.26-2.09 3.55-5.17 3.55-8.92z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.37 14.21c-.25-.75-.39-1.55-.39-2.38s.14-1.63.39-2.38L1.27 6.27C.46 7.9 0 9.73 0 11.83c0 2.1.46 3.93 1.27 5.56l4.1-3.18z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.87-3c-1.08.72-2.45 1.16-4.06 1.16-3.05 0-5.65-1.87-6.63-4.75l-4.1 3.18C3.25 21.31 7.31 24 12 24z"
                      />
                    </svg>
                  )}
                  <span>
                    {mode === 'login' ? 'Continuar com Gmail (Google)' : 'Cadastrar com Gmail (Google)'}
                  </span>
                </button>

                <div className="relative flex items-center justify-center">
                  <div className="border-t border-slate-200 dark:border-slate-800 w-full" />
                  <span className="bg-white dark:bg-slate-900 px-3 text-[11px] font-medium text-slate-400 whitespace-nowrap">
                    ou acesse com
                  </span>
                  <div className="border-t border-slate-200 dark:border-slate-800 w-full" />
                </div>

                {/* Seletor E-mail vs Telefone */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleTrocarMetodo('email')}
                    className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl border text-xs font-semibold transition-all ${
                      method === 'email'
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <Mail className="w-3.5 h-3.5" />
                    E-mail
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTrocarMetodo('phone')}
                    className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl border text-xs font-semibold transition-all ${
                      method === 'phone'
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <Phone className="w-3.5 h-3.5" />
                    Telefone (SMS)
                  </button>
                </div>
              </>
            )}

            {/* Formulário de E-mail e Senha */}
            {(method === 'email' || modoRecuperarSenha) && (
              <form onSubmit={handleEmailSubmit} className="space-y-4">
                {mode === 'register' && !modoRecuperarSenha && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Nome completo
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        required
                        maxLength={120}
                        value={nome}
                        onChange={(e) => setNome(e.target.value)}
                        placeholder="Ex: Mariana Duarte"
                        className="w-full pl-9 pr-3 py-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Endereço de e-mail
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      maxLength={254}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="voce@empresa.com.br"
                      className="w-full pl-9 pr-3 py-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                {!modoRecuperarSenha && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Senha
                      </label>
                      {mode === 'login' && (
                        <button
                          type="button"
                          onClick={() => {
                            limparMensagens();
                            setModoRecuperarSenha(true);
                          }}
                          className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          Esqueci minha senha
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type={mostrarSenha ? 'text' : 'password'}
                        required
                        minLength={6}
                        value={senha}
                        onChange={(e) => setSenha(e.target.value)}
                        placeholder="Mínimo 6 caracteres"
                        className="w-full pl-9 pr-10 py-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => setMostrarSenha((prev) => !prev)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                        aria-label={mostrarSenha ? 'Ocultar senha' : 'Mostrar senha'}
                      >
                        {mostrarSenha ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {mode === 'register' && !modoRecuperarSenha && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Confirmar senha
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type={mostrarSenha ? 'text' : 'password'}
                        required
                        minLength={6}
                        value={confirmarSenha}
                        onChange={(e) => setConfirmarSenha(e.target.value)}
                        placeholder="Repita a senha"
                        className="w-full pl-9 pr-3 py-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={carregandoSubmit || carregandoGoogle}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {carregandoSubmit ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <span>
                        {modoRecuperarSenha
                          ? 'Enviar link de redefinição'
                          : mode === 'register'
                          ? 'Criar conta com e-mail'
                          : 'Entrar com e-mail'}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>

                {modoRecuperarSenha && (
                  <button
                    type="button"
                    onClick={() => {
                      limparMensagens();
                      setModoRecuperarSenha(false);
                    }}
                    className="w-full flex items-center justify-center gap-1.5 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Voltar para o login
                  </button>
                )}
              </form>
            )}

            {/* Formulário de Telefone (SMS) */}
            {method === 'phone' && !modoRecuperarSenha && (
              <>
                {!confirmationResult ? (
                  <form onSubmit={handleEnviarSms} className="space-y-4">
                    {mode === 'register' && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          Nome completo
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            required
                            maxLength={120}
                            value={nome}
                            onChange={(e) => setNome(e.target.value)}
                            placeholder="Ex: Mariana Duarte"
                            className="w-full pl-9 pr-3 py-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Número de celular (com DDD)
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={ddi}
                          onChange={(e) => setDdi(e.target.value)}
                          aria-label="Código do país (DDI)"
                          maxLength={5}
                          className="w-16 px-2.5 py-2.5 text-xs font-mono font-semibold text-center bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <div className="relative flex-1">
                          <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="tel"
                            required
                            inputMode="numeric"
                            value={telefone}
                            onChange={(e) => setTelefone(formatarTelefoneBrInput(e.target.value))}
                            placeholder="(11) 99999-9999"
                            className="w-full pl-9 pr-3 py-2.5 text-xs font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                        Você receberá um código de 6 dígitos via SMS para confirmar seu acesso.
                      </p>
                    </div>

                    <button
                      type="submit"
                      disabled={carregandoSubmit || carregandoGoogle}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-60 cursor-pointer"
                    >
                      {carregandoSubmit ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <>
                          <span>Enviar código por SMS</span>
                          <ArrowRight className="w-4 h-4" />
                        </>
                      )}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleConfirmarSms} className="space-y-4">
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
                      <span>
                        Número: <strong className="font-mono text-slate-900 dark:text-white">{telefoneEnviadoE164}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmationResult(null);
                          setCodigoSms('');
                          limparRecaptcha();
                          limparMensagens();
                        }}
                        className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                      >
                        Alterar número
                      </button>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Código de verificação (6 dígitos)
                      </label>
                      <div className="relative">
                        <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          required
                          inputMode="numeric"
                          maxLength={6}
                          value={codigoSms}
                          onChange={(e) => setCodigoSms(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="000000"
                          className="w-full pl-9 pr-3 py-2.5 text-sm font-mono font-bold tracking-[0.35em] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={carregandoSubmit}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-60 cursor-pointer"
                    >
                      {carregandoSubmit ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <>
                          <span>Confirmar código e entrar</span>
                          <CheckCircle2 className="w-4 h-4" />
                        </>
                      )}
                    </button>
                  </form>
                )}
              </>
            )}

            {/* Contêiner reCAPTCHA invisível para autenticação por telefone */}
            <div ref={recaptchaContainerRef} />
          </div>
        </div>
      </div>
    </div>
  );
}
