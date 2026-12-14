import { fetchCandles } from "../src/market.js";
import { hourlyRows } from "../src/history.js";
import { writeFileSync } from "node:fs";

const candles = await fetchCandles("BTCUSDT", 21500, undefined, "1h");
const rows = hourlyRows(candles).slice(-17545);
if (rows.length !== 17545) throw Error("Histórico incompleto");
const time = i => new Date(rows[i].openTime).toISOString().slice(0,13) + "h";
const split = 24 + 8760;
const end = rows.length;
const rules = [];
for (const [x,y,label] of [
  ["a","b","LSMA 1700 / LSMA 3800"], ["m","a","MA 800 / LSMA 1700"],
  ["m","b","MA 800 / LSMA 3800"], ["close","a","Preço / LSMA 1700"],
  ["close","b","Preço / LSMA 3800"], ["close","m","Preço / MA 800"]
]) {
  for (const d of [1,-1]) rules.push([label + (d > 0 ? " ↑" : " ↓"), i =>
    d*(rows[i][x]-rows[i][y]) > 0 && d*(rows[i-1][x]-rows[i-1][y]) <= 0]);
}
for (const d of [1,-1]) {
  rules.push([d > 0 ? "Três subindo" : "Três caindo", i =>
    ["a","b","m"].every(k => d*(rows[i][k]-rows[i-24][k]) > 0)]);
  rules.push([d > 0 ? "Acima das três" : "Abaixo das três", i => rows[i].regime === d+1]);
}
rules.push(["Entre as médias", i => rows[i].regime === 1], ["Base", () => true]);
const pct = n => n.toFixed(2)+"%";
const report = ["# BTCUSDT · 1 hora", "", "Binance Spot, UTC. "+time(25)+" até "+time(end-1)+". Corte em "+time(split+1)+". Duas janelas de 365 dias. Médias aquecidas antes do início.", "",
"↑ indica que a primeira linha cruzou a segunda para cima. ↓ indica o inverso. Inclinação compara com 24h antes. Estados e base observados uma vez por dia, na mesma hora UTC. Cruzamentos observados a cada fechamento, sem sobreposição por regra e prazo. Entrada na abertura seguinte, saída após o prazo. Alta e média brutas. Líquido desconta 0,20 ponto percentual por operação. Venda simulada usa o inverso do retorno, sem alavancagem, financiamento ou aluguel. Sem stop intraperíodo. Pior é o pior retorno bruto no fechamento. Amostras pequenas e testes múltiplos limitam a interpretação.", "",
"Os avisos no app usam a posição do último fechamento e retornos de fechamento a fechamento em 24h, sem custos, por ativo. Não extrapolam estes testes de entrada.", ""];
const events = ["Sinal;Hora da entrada UTC;Entrada;Saida 24h;Retorno bruto %"];
for (const h of [24,6,72]) {
  report.push("## "+h+" horas","","|Sinal|Ano 1 n|Alta|Média|Ano 2 n|Alta|Média|Compra líq. ano 2|Venda líq. ano 2|Pior ano 2|","|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const [idx,[name,test]] of rules.entries()) {
    const cells = [name];
    for (const [from,to] of [[24,split],[split,end-1]]) {
      const returns = [];
      for(let i=from;i+h<=to;i+=idx<12?1:24) {
        if (!test(i)) continue;
        const entry = rows[i+1].open, exit = rows[i+h].close;
        const r = 100*(exit/entry-1);
        returns.push(r);
        if(h===24 && idx<12) events.push([name,time(i+1),entry,exit,r.toFixed(4)].join(";"));
        if(idx<12) i+=h-1;
        else if(h>24) i+=h-24;
      }
      const n = returns.length;
      const mean = returns.reduce((s,r)=>s+r,0)/n;
      cells.push(n,n?pct(100*returns.filter(x=>x>0).length/n):"-",n?pct(mean):"-");
      if(from===split) cells.push(...(n?[pct(mean-.2),pct(-mean-.2),pct(Math.min(...returns))]:["-","-","-"]));
    }
    report.push("|"+cells.join("|")+"|");
  }
  report.push("");
}
writeFileSync(new URL("BTC.md",import.meta.url),report.join("\n"));
writeFileSync(new URL("cruzamentos.csv",import.meta.url),"\ufeff"+events.join("\n")+"\n");
