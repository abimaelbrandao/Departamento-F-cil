import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../services/api';
import { Empregado, Empresa, ESocialEvento, PeriodoFerias } from '../types/dp';
import {
  AlertTriangle,
  Bot,
  Building2,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Globe,
  MessageSquare,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react';

interface FonteIA {
  url: string;
  title?: string;
}

interface MensagemChat {
  remetente: 'usuario' | 'ia';
  texto: string;
  fontes?: FonteIA[];
  isGreeting?: boolean;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  competenciaAtual: string;
  empresaAtiva?: Empresa | null;
  empregados?: Empregado[];
  periodosFerias?: PeriodoFerias[];
  folhaStatus?: string;
  esocialEventos?: ESocialEvento[];
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900 dark:text-white">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      return (
        <code
          key={idx}
          className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700/80 text-[11px] font-mono text-indigo-700 dark:text-indigo-300"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{token}</React.Fragment>;
  });
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed);
}

function parseTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(c => c.trim());
}

const RenderRespostaIA: React.FC<{ texto: string; isUser: boolean }> = ({ texto, isUser }) => {
  if (isUser) {
    return <div className="whitespace-pre-line">{texto}</div>;
  }

  const lines = texto.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Bloco de tabela Markdown
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = parseTableCells(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && !isTableSeparatorLine(lines[i])) {
        rows.push(parseTableCells(lines[i]));
        i++;
      }
      blocks.push(
        <div
          key={`tbl-${i}`}
          className="my-2 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/70"
        >
          <table className="min-w-full text-[11px] text-left border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200">
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-2.5 py-2 font-semibold border-b border-slate-200 dark:border-slate-700 whitespace-nowrap">
                    {renderInlineMarkdown(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 text-slate-700 dark:text-slate-300 align-top">
                      {renderInlineMarkdown(row[cIdx] || '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Títulos
    if (trimmed.startsWith('### ')) {
      blocks.push(
        <h4 key={`h4-${i}`} className="text-xs font-bold text-indigo-700 dark:text-indigo-300 mt-2.5 mb-1">
          {renderInlineMarkdown(trimmed.slice(4))}
        </h4>
      );
      i++;
      continue;
    }
    if (trimmed.startsWith('## ') || trimmed.startsWith('# ')) {
      const content = trimmed.replace(/^#{1,2}\s+/, '');
      blocks.push(
        <h3 key={`h3-${i}`} className="text-[13px] font-bold text-slate-900 dark:text-white mt-2.5 mb-1 border-b border-slate-200/70 dark:border-slate-700/70 pb-1">
          {renderInlineMarkdown(content)}
        </h3>
      );
      i++;
      continue;
    }

    // Listas com marcador
    if (/^([•\-\*])\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^([•\-\*])\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^([•\-\*])\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc pl-4 space-y-1 my-1">
          {items.map((it, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineMarkdown(it)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Listas numeradas
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="list-decimal pl-4 space-y-1 my-1">
          {items.map((it, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineMarkdown(it)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Parágrafo normal
    blocks.push(
      <p key={`p-${i}`} className="leading-relaxed my-1">
        {renderInlineMarkdown(trimmed)}
      </p>
    );
    i++;
  }

  return <div className="space-y-0.5">{blocks}</div>;
};

export const AIAssistantModal: React.FC<Props> = ({
  isOpen,
  onClose,
  competenciaAtual,
  empresaAtiva = null,
  empregados = [],
  periodosFerias = [],
  folhaStatus,
  esocialEventos = [],
}) => {
  const [abaAtiva, setAbaAtiva] = useState<'chat' | 'escala'>('chat');
  const [pergunta, setPergunta] = useState('');
  const [carregando, setCarregando] = useState(false);
  const [usarBuscaWeb, setUsarBuscaWeb] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Resumo real da empresa e alertas DP
  const resumoDP = useMemo(() => {
    const hojeMs = Date.now();
    const ativos = empregados.filter(e => e.status === 'ativo');
    const emAdmissao = empregados.filter(e => e.status === 'em_admissao');
    const afastados = empregados.filter(e => e.status === 'afastado');
    const alertas: string[] = [];

    if (!empresaAtiva) {
      alertas.push('Nenhuma empresa selecionada ainda.');
    } else {
      if (ativos.length === 0 && emAdmissao.length === 0) {
        alertas.push('Empresa sem colaboradores cadastrados ainda.');
      }
      if (emAdmissao.length > 0) {
        alertas.push(`${emAdmissao.length} admissão(ões) em andamento.`);
      }
      for (const emp of ativos) {
        const horasSem = Number(emp.jornadaHorasSemanais || 0);
        const escalaDesc = String(emp.escala || '');
        if (horasSem > 42 || /6\s*x\s*1/i.test(escalaDesc)) {
          alertas.push(
            `${emp.nomeCompleto}: jornada ${horasSem || '?'}h/sem (${escalaDesc || 'sem escala'}) precisa adequação à EC 141/2026 (fim da 6x1, máx 42h/210h).`
          );
        }
        if (emp.tipoContrato === 'EXPERIENCIA_45_45' && emp.dataAdmissao) {
          const diasCasa = Math.floor((hojeMs - new Date(emp.dataAdmissao + 'T12:00:00').getTime()) / 86400000);
          if (diasCasa >= 35 && diasCasa <= 46) {
            alertas.push(`${emp.nomeCompleto}: experiência perto de 45 dias (${diasCasa}d).`);
          } else if (diasCasa >= 80 && diasCasa <= 92) {
            alertas.push(`${emp.nomeCompleto}: experiência perto de 90 dias (${diasCasa}d).`);
          }
        }
        const pendDocs = (emp.documentosAdmissao || []).filter(d => d.obrigatorio && !d.recebido);
        if (pendDocs.length > 0) {
          alertas.push(`${emp.nomeCompleto}: ${pendDocs.length} doc(s) admissional(is) pendente(s).`);
        }
      }
      for (const fer of periodosFerias) {
        if (fer.saldoDiasRestantes > 0 && fer.periodoConcessivoFim) {
          const diasRest = Math.floor((new Date(fer.periodoConcessivoFim + 'T12:00:00').getTime() - hojeMs) / 86400000);
          const nome = empregados.find(e => e.id === fer.empregadoId)?.nomeCompleto || 'Colaborador';
          if (diasRest < 0) {
            alertas.push(`Férias vencidas (risco de dobra): ${nome}.`);
          } else if (diasRest <= 60) {
            alertas.push(`Férias vencendo em ${diasRest}d: ${nome}.`);
          }
        }
      }
      if (folhaStatus && folhaStatus !== 'FECHADA') {
        alertas.push(`Folha ${competenciaAtual} ainda ${folhaStatus.toLowerCase()}.`);
      }
      const esocialPend = esocialEventos.filter(ev => ev.statusEnvio === 'GERADO').length;
      if (esocialPend > 0) {
        alertas.push(`${esocialPend} evento(s) eSocial aguardando transmissão.`);
      }
    }

    return {
      ativos,
      emAdmissao,
      afastados,
      efetivoOperacional: ativos.length + emAdmissao.length,
      alertas,
    };
  }, [empresaAtiva, empregados, periodosFerias, folhaStatus, esocialEventos, competenciaAtual]);

  const criarSaudacao = (): MensagemChat => {
    const nomeEmp = empresaAtiva?.nomeFantasia || empresaAtiva?.razaoSocial;
    const blocoEmpresa = nomeEmp
      ? `Empresa conectada: **${nomeEmp}** — **${resumoDP.ativos.length} ativo(s)**${resumoDP.emAdmissao.length > 0 ? ` e ${resumoDP.emAdmissao.length} em admissão` : ''} (Competência **${competenciaAtual}**).`
      : `Modo consulta geral — cadastre ou selecione uma empresa para auditoria automática e escalas com sua equipe real.`;

    return {
      remetente: 'ia',
      isGreeting: true,
      texto: `Olá! Sou o **Consultor Sênior Trabalhista, Especialista em DP e Engenheiro de Escalas CLT**.\n\n${blocoEmpresa}\n\nPosso ajudar você com:\n• **Legislação Trabalhista & Novas Leis 2026**: EC 141/2026 (**fim da escala 6x1** desde 16/12/2026, teto de **42h/sem e 210h/mês** → 40h/200h em 12/2027), IRRF Lei 15.270 (isenção até R$ 5 mil), INSS 2026, NR-1 psicossociais e eSocial\n• **DP em Dia**: auditoria de adequação à EC 141/2026, férias, experiência 45/90 dias, documentos e prazos legais\n• **Engenharia de Escalas (Pós-6x1)**: projeção semanal pela quantidade exata de funcionários (**5x2 com 2 folgas**, 4x3, 12x36 em setores autorizados ou tempo parcial) sem passivo trabalhista.`,
    };
  };

  const [mensagens, setMensagens] = useState<MensagemChat[]>([criarSaudacao()]);

  // Estado do Projetor de Escala CLT
  const [qtdFuncionarios, setQtdFuncionarios] = useState<number>(Math.max(1, resumoDP.efetivoOperacional || 1));
  const [ramoOperacao, setRamoOperacao] = useState<string>('Comércio / Atendimento');
  const [modeloEscala, setModeloEscala] = useState<string>('Automática (IA recomenda)');
  const [diasFuncionamento, setDiasFuncionamento] = useState<number>(6);
  const [horarioOperacao, setHorarioOperacao] = useState<string>('08:00 às 18:00');
  const [minimoPorTurno, setMinimoPorTurno] = useState<number>(1);
  const [observacoesEscala, setObservacoesEscala] = useState<string>('');

  // Sincroniza saudação inicial (se usuário ainda não enviou pergunta) e efetivo sugerido ao abrir/trocar empresa
  useEffect(() => {
    if (!isOpen) return;
    setQtdFuncionarios(Math.max(1, resumoDP.efetivoOperacional || 1));
    setMensagens(prev => {
      const temConversa = prev.some(m => m.remetente === 'usuario');
      return temConversa ? prev : [criarSaudacao()];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, empresaAtiva?.id, resumoDP.ativos.length, resumoDP.emAdmissao.length, competenciaAtual]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [mensagens, carregando, abaAtiva]);

  // Pré-análise matemática de viabilidade CLT pós-EC 141/2026 no cliente
  const preAnaliseCLT = useMemo(() => {
    const eh24h =
      ramoOperacao.includes('24h') ||
      horarioOperacao.toLowerCase().includes('24h') ||
      modeloEscala.includes('12x36');
    const avisos: string[] = [];

    if (eh24h && modeloEscala.includes('12x36')) {
      const minimoIdeal = 4 * minimoPorTurno;
      if (qtdFuncionarios < minimoIdeal) {
        avisos.push(
          `Para cobrir operação contínua 24h em 12x36 com ${minimoPorTurno} pessoa(s) por turno sem horas extras, o mínimo matemático é ${minimoIdeal} colaboradores (4 turmas: A/B Dia e C/D Noite, com média de 42h/sem compatível com a EC 141/2026). Com ${qtdFuncionarios}, haverá lacuna de cobertura.`
        );
      }
    } else if (diasFuncionamento >= 6 && qtdFuncionarios < 2 * minimoPorTurno) {
      avisos.push(
        `Com a extinção da escala 6x1 (EC 141/2026, em vigor desde 16/12/2026), todo colaborador tem direito a 2 folgas semanais (regime mínimo 5x2). Com ${qtdFuncionarios} colaborador(es) abrindo ${diasFuncionamento} dias/semana e mínimo de ${minimoPorTurno} por turno, faltam braços para cobrir todas as folgas sem irregularidade — recomenda-se ao menos ${2 * minimoPorTurno} colaboradores em revezamento 5x2 ou folguista.`
      );
    }

    if (ramoOperacao.includes('Doméstico') && diasFuncionamento > 5 && qtdFuncionarios === 1) {
      avisos.push(
        'Empregado doméstico (LC 150 + EC 141/2026) também tem direito a 2 folgas semanais e teto de 42h/sem (210h/mês, sem 6x1), trabalhando no máximo 5 dias na semana.'
      );
    }

    return {
      temAlerta: avisos.length > 0,
      mensagens: avisos,
    };
  }, [qtdFuncionarios, ramoOperacao, modeloEscala, diasFuncionamento, horarioOperacao, minimoPorTurno]);

  if (!isOpen) return null;

  const enviarMensagem = async (textoParaEnviar?: string, escalaConfigExtra?: Record<string, any>) => {
    const texto = (textoParaEnviar ?? pergunta).trim();
    if (!texto || carregando) return;

    const novas: MensagemChat[] = [...mensagens, { remetente: 'usuario', texto }];
    setMensagens(novas);
    if (!textoParaEnviar) setPergunta('');
    setCarregando(true);
    setAbaAtiva('chat');

    try {
      const historicoParaEnviar = novas
        .slice(0, -1)
        .filter(m => !m.isGreeting)
        .slice(-6)
        .map(m => ({ remetente: m.remetente, texto: m.texto }));

      const res = await api.consultarIA(
        texto,
        {
          competencia: competenciaAtual,
          empresaId: empresaAtiva?.id,
          ...(escalaConfigExtra ? { escalaConfig: escalaConfigExtra } : {}),
        },
        {
          historico: historicoParaEnviar,
          usarBuscaWeb,
        }
      );

      setMensagens([
        ...novas,
        {
          remetente: 'ia',
          texto: res.resposta,
          fontes: res.fontes,
        },
      ]);
    } catch (err: any) {
      setMensagens([
        ...novas,
        {
          remetente: 'ia',
          texto: err?.message || 'Houve um erro ao processar a consulta. Verifique sua conexão.',
        },
      ]);
    } finally {
      setCarregando(false);
    }
  };

  const projetarEscalaCLT = () => {
    const config = {
      quantidadeFuncionarios: qtdFuncionarios,
      equipeRealAtiva: resumoDP.ativos.length,
      ramoOperacao,
      modeloEscalaPreferido: modeloEscala,
      diasFuncionamentoSemana: diasFuncionamento,
      horarioOperacao,
      minimoPorTurno,
      observacoesExtras: observacoesEscala.trim() || undefined,
    };

    const prompt = `Projete uma escala de trabalho CLT completa para ${qtdFuncionarios} funcionário(s) no ramo "${ramoOperacao}", operando ${diasFuncionamento} dias por semana no horário "${horarioOperacao}", exigindo no mínimo ${minimoPorTurno} colaborador(es) por turno, modelo "${modeloEscala}".${
      observacoesEscala.trim() ? ` Observações: ${observacoesEscala.trim()}.` : ''
    } Avalie a viabilidade matemática para evitar passivo trabalhista, monte a tabela semanal (Segunda a Domingo) com horários, intervalos e folgas/DSR, e liste os requisitos legais obrigatórios (interjornada, domingos, acordos).`;

    enviarMensagem(prompt, config);
  };

  const handleRamoChange = (novoRamo: string) => {
    setRamoOperacao(novoRamo);
    if (novoRamo.includes('24h')) {
      setDiasFuncionamento(7);
      setHorarioOperacao('00:00 às 24:00 (24h contínuo)');
      setModeloEscala('12x36 (Setores autorizados / média 42h/sem)');
    } else if (novoRamo.includes('Escritório')) {
      setDiasFuncionamento(5);
      setHorarioOperacao('08:00 às 17:24');
      setModeloEscala('5x2 (42h/sem • Divisor 210h — EC 141/2026)');
    } else if (novoRamo.includes('Doméstico')) {
      setDiasFuncionamento(5);
      setHorarioOperacao('08:00 às 17:00');
      setModeloEscala('Automática (IA recomenda)');
    } else {
      setDiasFuncionamento(6);
      setHorarioOperacao('08:00 às 18:00');
      setModeloEscala('Automática (IA recomenda)');
    }
  };

  const perguntasRapidas = [
    resumoDP.efetivoOperacional > 0
      ? `Minha equipe tem ${resumoDP.efetivoOperacional} colaborador(es): projete a escala 5x2/revezamento dentro da nova lei (42h/sem, 2 folgas, sem 6x1)`
      : 'Como substituir a extinta escala 6x1 pela 5x2 (42h/sem e 210h/mês) em empresa que abre sábado ou domingo?',
    'Audite meu DP para a EC 141/2026 (fim da 6x1, 42h/210h, eSocial) e demais pendências para deixar tudo em dia',
    'Explique o fim da escala 6x1 (EC 141/2026): transição 42h/210h para 40h/200h, irredutibilidade salarial e novo valor da hora extra',
    'Quais atualizações vigentes (EC 141/2026, IRRF R$ 5 mil, INSS 2026, NR-1 psicossociais, FGTS Digital, DET) exigem atenção agora?',
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/65 dark:bg-black/80 backdrop-blur-xs">
      <div className="relative w-full max-w-3xl bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col h-[90vh] transition-colors">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/95">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-600 text-white rounded-xl shadow-xs">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-2">
                Consultor Trabalhista & Engenheiro de Escalas IA
                <span className="text-[10px] font-bold px-2 py-0.5 bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 rounded-full">
                  CLT • eSocial • 2026
                </span>
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Leis atualizadas, auditoria de DP em dia e dimensionamento de escalas
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {mensagens.some(m => !m.isGreeting) && (
              <button
                onClick={() => setMensagens([criarSaudacao()])}
                className="px-2.5 py-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-lg flex items-center gap-1 transition-colors"
                title="Reiniciar conversa"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Nova conversa</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
              aria-label="Fechar consultor"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Faixa de Diagnóstico Real do DP */}
        <div className="px-5 py-2 bg-indigo-50/70 dark:bg-indigo-950/30 border-b border-indigo-100 dark:border-indigo-900/50 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-3 text-slate-700 dark:text-slate-300">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Building2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              {empresaAtiva ? (empresaAtiva.nomeFantasia || empresaAtiva.razaoSocial) : 'Sem empresa selecionada'}
            </span>
            <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400">
              <Users className="w-3.5 h-3.5 text-indigo-500" />
              <strong>{resumoDP.ativos.length}</strong> ativo(s)
              {resumoDP.emAdmissao.length > 0 && ` (+${resumoDP.emAdmissao.length} em admissão)`}
            </span>
          </div>

          {resumoDP.alertas.length > 0 ? (
            <button
              onClick={() =>
                enviarMensagem(
                  'Audite os alertas e pendências atuais do meu Departamento Pessoal e me dê um plano passo a passo para regularizar tudo dentro da lei.'
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 hover:bg-amber-200/80 dark:bg-amber-950/70 dark:hover:bg-amber-900/70 text-amber-800 dark:text-amber-300 font-semibold transition-colors"
              title="Clique para auditar as pendências com a IA"
            >
              <AlertTriangle className="w-3 h-3" />
              {resumoDP.alertas.length} ponto(s) de atenção no DP • Auditar
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-semibold">
              <CheckCircle2 className="w-3 h-3" />
              DP sem alertas críticos na seleção
            </span>
          )}
        </div>

        {/* Abas de Modo */}
        <div className="px-5 pt-2.5 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <button
              onClick={() => setAbaAtiva('chat')}
              className={`px-3.5 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition-colors flex items-center gap-1.5 ${
                abaAtiva === 'chat'
                  ? 'border-indigo-600 text-indigo-700 dark:text-indigo-300 bg-indigo-50/50 dark:bg-indigo-950/30'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Consultor & Leis Trabalhistas
            </button>
            <button
              onClick={() => setAbaAtiva('escala')}
              className={`px-3.5 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition-colors flex items-center gap-1.5 ${
                abaAtiva === 'escala'
                  ? 'border-indigo-600 text-indigo-700 dark:text-indigo-300 bg-indigo-50/50 dark:bg-indigo-950/30'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5" />
              Projetor de Escala CLT
            </button>
          </div>

          <label
            className="flex items-center gap-1.5 pb-1.5 cursor-pointer text-[11px] text-slate-500 dark:text-slate-400 select-none"
            title="Quando ativado, tenta complementar com pesquisa Web em tempo real (sujeito à cota da chave API)"
          >
            <input
              type="checkbox"
              checked={usarBuscaWeb}
              onChange={e => setUsarBuscaWeb(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5"
            />
            <Globe className="w-3 h-3 text-slate-400" />
            <span>Busca Web</span>
          </label>
        </div>

        {/* Conteúdo Principal */}
        {abaAtiva === 'chat' ? (
          <>
            {/* Corpo do Chat */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {mensagens.map((msg, i) => (
                <div
                  key={i}
                  className={`flex items-start gap-2.5 ${msg.remetente === 'usuario' ? 'justify-end' : 'justify-start'}`}
                >
                  {msg.remetente === 'ia' && (
                    <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center flex-shrink-0 text-xs shadow-xs">
                      <Bot className="w-4 h-4" />
                    </div>
                  )}
                  <div
                    className={`max-w-[86%] p-3.5 rounded-2xl text-xs shadow-xs ${
                      msg.remetente === 'usuario'
                        ? 'bg-indigo-600 text-white rounded-br-none'
                        : 'bg-slate-100 dark:bg-slate-800/90 text-slate-800 dark:text-slate-100 rounded-bl-none border border-slate-200/70 dark:border-slate-700'
                    }`}
                  >
                    <RenderRespostaIA texto={msg.texto} isUser={msg.remetente === 'usuario'} />

                    {msg.fontes && msg.fontes.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-slate-200 dark:border-slate-700">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
                          Fontes consultadas
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {msg.fontes.map((f, idx) => (
                            <a
                              key={idx}
                              href={f.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px] text-indigo-600 dark:text-indigo-400 hover:underline max-w-[220px] truncate"
                            >
                              <ExternalLink className="w-2.5 h-2.5 flex-shrink-0" />
                              <span className="truncate">{f.title || f.url}</span>
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {carregando && (
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 italic p-2">
                  <div className="w-2 h-2 rounded-full bg-indigo-500 animate-ping" />
                  Analisando legislação trabalhista vigente, dados da equipe e regras de escala...
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Sugestões Rápidas */}
            <div className="px-5 py-2.5 bg-slate-50/70 dark:bg-slate-900/60 border-t border-slate-100 dark:border-slate-800">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 block mb-1.5">
                Ações & Consultas Inteligentes
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {perguntasRapidas.map((item, idx) => (
                  <button
                    key={idx}
                    onClick={() => enviarMensagem(item)}
                    disabled={carregando}
                    className="text-[11px] bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 px-2.5 py-2 rounded-lg transition-colors text-left disabled:opacity-50"
                  >
                    <span className="line-clamp-2 leading-snug">{item}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Footer Input */}
            <div className="p-3.5 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2">
              <input
                type="text"
                value={pergunta}
                onChange={e => setPergunta(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && enviarMensagem()}
                placeholder="Pergunte sobre leis atualizadas, eSocial, férias, rescisão ou peça uma escala..."
                className="flex-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-4 py-2.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                onClick={() => enviarMensagem()}
                disabled={!pergunta.trim() || carregando}
                className="px-3.5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl transition-colors disabled:opacity-50 flex items-center gap-1.5 text-xs font-semibold"
                title="Enviar Pergunta"
              >
                <Send className="w-4 h-4" />
                <span className="hidden sm:inline">Consultar</span>
              </button>
            </div>
          </>
        ) : (
          /* Aba Projetor de Escala CLT */
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <CalendarClock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    Engenharia de Escala Pós-6x1 (EC 141/2026)
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    A escala 6x1 foi extinta em 16/12/2026. O consultor projeta escalas com 2 folgas semanais obrigatórias e limite vigente de 42h/sem (divisor 210h), respeitando intervalo intrajornada e 35h de descanso (11h + 24h).
                  </p>
                </div>
                <span className="text-[10px] font-semibold px-2.5 py-1 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 whitespace-nowrap">
                  {resumoDP.efetivoOperacional > 0
                    ? `Equipe ativa: ${resumoDP.efetivoOperacional}`
                    : 'Modo simulação'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Quantidade de Funcionários */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Quantidade de Funcionários para a Escala
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setQtdFuncionarios(v => Math.max(1, v - 1))}
                    className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-100 dark:hover:bg-slate-700"
                  >
                    -
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={qtdFuncionarios}
                    onChange={e => setQtdFuncionarios(Math.max(1, Number(e.target.value) || 1))}
                    className="w-24 text-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg py-2 text-sm font-bold text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setQtdFuncionarios(v => Math.min(500, v + 1))}
                    className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-100 dark:hover:bg-slate-700"
                  >
                    +
                  </button>
                  {resumoDP.efetivoOperacional > 0 && qtdFuncionarios !== resumoDP.efetivoOperacional && (
                    <button
                      type="button"
                      onClick={() => setQtdFuncionarios(resumoDP.efetivoOperacional)}
                      className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                    >
                      Usar equipe ({resumoDP.efetivoOperacional})
                    </button>
                  )}
                </div>
              </div>

              {/* Mínimo por Turno */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Mínimo de Pessoas Simultâneas por Turno
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={minimoPorTurno}
                  onChange={e => setMinimoPorTurno(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>

              {/* Ramo / Tipo de Operação */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Tipo de Operação / Ramo
                </label>
                <select
                  value={ramoOperacao}
                  onChange={e => handleRamoChange(e.target.value)}
                  className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  <option value="Comércio / Atendimento">Comércio / Atendimento</option>
                  <option value="Escritório / Administrativo">Escritório / Administrativo</option>
                  <option value="Operação Contínua 24h / Portaria / Saúde">Operação Contínua 24h / Portaria / Saúde</option>
                  <option value="Indústria / Produção">Indústria / Produção</option>
                  <option value="Empregador Doméstico (LC 150)">Empregador Doméstico (LC 150)</option>
                </select>
              </div>

              {/* Modelo de Escala */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Modelo de Escala Desejado
                </label>
                <select
                  value={modeloEscala}
                  onChange={e => setModeloEscala(e.target.value)}
                  className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  <option value="Automática (IA recomenda)">Automática (IA recomenda a ideal pós-6x1)</option>
                  <option value="5x2 (42h/sem • Divisor 210h — EC 141/2026)">5x2 — 42h/sem (Divisor 210h • Vigente EC 141/2026)</option>
                  <option value="5x2 (40h/sem • Divisor 200h — 8h/dia)">5x2 — 40h/sem (Divisor 200h • Meta 2027 / 8h/dia)</option>
                  <option value="4x3 (4 dias trabalho x 3 folgas)">4x3 — Semana de 4 dias (4 dias × 3 folgas)</option>
                  <option value="12x36 (Setores autorizados / média 42h/sem)">12x36 — 12h × 36h (Setores essenciais / Acordo)</option>
                  <option value="Tempo Parcial (Art. 58-A CLT + 2 folgas)">Tempo Parcial — Art. 58-A (26h/30h + 2 folgas)</option>
                </select>
              </div>

              {/* Dias de Funcionamento */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Dias de Funcionamento da Empresa
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[5, 6, 7].map(dias => (
                    <button
                      key={dias}
                      type="button"
                      onClick={() => setDiasFuncionamento(dias)}
                      className={`py-2 px-2 rounded-lg text-xs font-semibold border transition-colors ${
                        diasFuncionamento === dias
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                      }`}
                    >
                      {dias} dias/sem
                    </button>
                  ))}
                </div>
              </div>

              {/* Horário de Operação */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Janela de Horário de Operação
                </label>
                <input
                  type="text"
                  value={horarioOperacao}
                  onChange={e => setHorarioOperacao(e.target.value)}
                  placeholder="Ex: 08:00 às 18:00 ou 06:00 às 22:00"
                  className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {/* Observações */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Observações ou Particularidades (opcional)
              </label>
              <input
                type="text"
                value={observacoesEscala}
                onChange={e => setObservacoesEscala(e.target.value)}
                placeholder="Ex: Temos mulheres na equipe (Art. 386 CLT), pico de movimento aos sábados, turno noturno após 22h..."
                className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>

            {/* Pré-análise matemática CLT */}
            <div
              className={`rounded-xl p-3.5 border text-xs flex items-start gap-2.5 ${
                preAnaliseCLT.temAlerta
                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                  : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              }`}
            >
              {preAnaliseCLT.temAlerta ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
              )}
              <div className="space-y-1">
                <div className="font-bold">
                  Pré-análise Matemática CLT ({qtdFuncionarios} colaborador(es) • {diasFuncionamento} dias/sem)
                </div>
                {preAnaliseCLT.mensagens.length > 0 ? (
                  preAnaliseCLT.mensagens.map((msg, idx) => <p key={idx}>{msg}</p>)
                ) : (
                  <p>
                    Efetivo preliminarmente compatível com a EC 141/2026 (2 folgas semanais obrigatórias, sem 6x1), respeitando teto de 42h/sem (divisor 210h), intervalo intrajornada e descanso interjornada de 11h + 24h de DSR (35h).
                  </p>
                )}
              </div>
            </div>

            <div className="pt-1 flex justify-end">
              <button
                type="button"
                onClick={projetarEscalaCLT}
                disabled={carregando}
                className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-sm transition-colors flex items-center gap-2 disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                Projetar Escala CLT com IA
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
