export const monthLabel=period=>new Date(period+'T00:00:00Z').toLocaleDateString('id-ID',{month:'long',year:'numeric',timeZone:'UTC'});
export const timeLabel=value=>value?new Date(value).toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Jakarta'})+' WIB':'—';
export const closingStatus=row=>row.status==='CLOSED'?'Selesai':row.status==='CURRENT'?'Berjalan':row.status==='REOPENED'?'Dibuka kembali':row.checked_at&&!row.issues?.length&&!Number(row.summary?.missing_cost||0)?'Menunggu pemeriksaan otomatis':'Belum lengkap';
export function filterPeriods(rows,year,month){return rows.filter(r=>(!year||r.period_start.slice(0,4)===year)&&(!month||r.period_start.slice(5,7)===month));}
export const metrics=[['sales','Penjualan neto'],['purchases','Pembelian neto (barang)'],['hpp','HPP estimasi'],['bop','Biaya operasional'],['profit','Laba bersih estimasi'],['cash_in','Kas masuk'],['cash_out','Kas keluar'],['cash_net','Arus kas bersih']];
export function sumMetrics(rows){return Object.fromEntries(metrics.map(([k])=>[k,rows.some(r=>r.summary?.[k]==null)?null:rows.reduce((sum,r)=>sum+Number(r.summary[k]),0)]));}
