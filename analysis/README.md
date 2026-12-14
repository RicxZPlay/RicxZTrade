# Leitura dos resultados de BTCUSDT

[Resultados completos](BTC.md) · [Operações simuladas de 24 horas](cruzamentos.csv) · [Dados de velas da Binance](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints)

## O que se repetiu

- Com as três médias caindo em relação a 24 horas antes, o preço recuou em média 0,41% e 1,02% nas 72 horas seguintes em cada ano. Uma venda simulada na abertura seguinte e encerrada após 72 horas renderia em média 0,21% e 0,82% após 0,20 ponto de custo. Foram 49 e 43 casos. Em 6 horas, a direção média mudou entre os anos.
- Acima das três, o retorno médio em 24 horas foi positivo nos dois anos, mas insuficiente para cobrir o custo adotado. Em 72 horas, a compra teria média líquida de −0,09% e +0,32%. No segundo ano só 42,5% desses casos terminaram em alta. Ganhos grandes podem elevar a média mesmo com poucas altas.
- Abaixo das três, a venda simulada em 72 horas ficou em −0,14% e +1,98% líquidos. O resultado favorável ficou concentrado no segundo ano. Em 24 horas a direção média se inverteu entre os anos.
- O cruzamento do preço para cima da MA 800 teve 45,95% de altas em 24 horas no primeiro ano e 59,26% no segundo. Os cruzamentos entre médias foram ainda mais raros. A MA 800 resume cerca de 33 dias, e as LSMAs estimam o fim da reta de regressão de cerca de 71 e 158 dias. Uma LSMA pode mudar de direção mesmo sem o preço a cruzar.

## Limites

O estudo é exploratório. As regras foram comparadas nos dois anos e a escolha final já viu os dois resultados. Falta validar em dados novos. Os prazos são alternativas independentes, não uma estratégia de carteira. Não há simulação de liquidação, execução intrabar ou imposto. Quedas extremas favorecem a média de vendas. O CSV contém apenas cruzamentos aceitos pelo espaçamento de 24 horas.

O app compara a posição do fechamento com as três médias, sem exigir uma inclinação específica. Conta exemplos do próprio ativo, um por dia na mesma hora UTC, até 730 dias no BTC e cerca de 341 nas alts após o aquecimento. O histórico disponível pode ser menor. A classe entre médias inclui toques. Com menos de 30 observações o app omite percentuais. Esse limite é uma escolha de apresentação, não uma garantia estatística.

Para atualizar as tabelas e o CSV, execute `node analysis/btc.mjs` na raiz do projeto. A janela acompanha a última hora fechada.
