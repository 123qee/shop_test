import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatChinaDateTime, type OrderExportRecord } from '@shared/orders';
import { api } from '../../api';
import { PlannerIcon } from '../planner/PlannerIcon';
import { errorMessage, fileSize, rangeText, recentTime, statusText } from './order-ui';

/** 这次实际导出的单数和件数（不含没导出的材质）。 */
function exportedTotals(record: OrderExportRecord) {
  return record.summary.filter((item) => item.exported).reduce(
    (sum, item) => ({ orders: sum.orders + item.orderCount, quantity: sum.quantity + item.quantity }),
    { orders: 0, quantity: 0 },
  );
}

export function OrderHistoryTab({ version, selectedId }: { version?: string; selectedId?: string }) {
  const [records, setRecords] = useState<OrderExportRecord[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const data = selectedId ? [await api.orderExportRecord(selectedId)] : await api.orderExports();
        if (alive) {
          setRecords(data);
          setError('');
        }
      } catch (err) {
        if (alive) setError(errorMessage(err));
      }
    }
    void load();
    return () => {
      alive = false;
    };
  }, [version, selectedId, attempt]);

  if (error) {
    return (
      <div className="error">
        {error}{' '}
        <button type="button" className="ghost orders-small" onClick={() => setAttempt((value) => value + 1)}>重试</button>
      </div>
    );
  }
  if (!records) return <div className="orders-loading">正在加载…</div>;
  if (!records.length) {
    return <section className="orders-card orders-empty">这台电脑还没有导出记录。其他设备的已导出标记会显示在订单列表中，文件需在原电脑下载。</section>;
  }
  // 只有一个导出方案时，每行的方案都一样，不再单独显示
  const showProfile = new Set(records.map((record) => record.profileName)).size > 1;

  return (
    <section className="orders-card orders-history-card">
      <div className="orders-history-head">
        <h3>{selectedId ? '这条订单的导出记录' : '导出记录'}{!selectedId && <span>{records.length} 次</span>}</h3>
        <p className="orders-hint" title="已导出标记通过云端共享，文件过期、重新同步或切换方案都不会清除标记">
          {selectedId
            ? <>只显示这条订单对应的导出记录，<Link to="/orders?tab=history">查看全部</Link>。</>
            : '本机导出的文件保留 30 天，过期后已导出标记仍会保留。'}
        </p>
      </div>
      <div className="orders-table-wrap">
        <table className="orders-table orders-history">
          <thead>
            <tr>
              <th>导出时间</th>
              <th>店铺与条件</th>
              <th>导出内容</th>
              <th>文件</th>
            </tr>
          </thead>
          <tbody>
            {records.map((record) => {
              const totals = exportedTotals(record);
              const timeNote = [recentTime(record.createdAt), showProfile ? `方案「${record.profileName}」` : ''].filter(Boolean).join(' · ');
              return (
                <tr key={record.id}>
                  <td className="nowrap">
                    <div className="orders-history-time">{formatChinaDateTime(record.createdAt)}</div>
                    {timeNote && <div className="orders-sub">{timeNote}</div>}
                  </td>
                  <td>
                    <div>{record.query.shops.map((shop) => shop.shopName).join('、')}</div>
                    <div className="orders-sub">
                      {statusText(record.query.statuses)} · {rangeText(record.query.from, record.query.to)}
                      {record.query.onlyNew ? ' · 只导新订单' : ' · 含导出过的'}
                    </div>
                  </td>
                  <td>
                    <div className="orders-history-total">{totals.orders} 单 · {totals.quantity} 件</div>
                    <div className="orders-summary-chips">
                      {/* 只列实际导出的材质，本次没导出的不再显示 */}
                      {record.summary.filter((item) => item.exported).map((item) => (
                        <span key={item.key} className="orders-summary-chip" title={`${item.orderCount} 单 · ${item.quantity} 件`}>
                          {item.label} {item.orderCount} 单
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>
                    {record.filesExpired ? (
                      <span className="orders-hint">已超过保留期，文件已清理</span>
                    ) : (
                      <div className="orders-history-files">
                        {record.files.map((file) => (
                          <a key={file.id} href={api.orderExportFileUrl(record.id, file.id)} download={file.name} title={`${file.orderCount} 单 · ${file.quantity} 件`}>
                            <span>{file.name}</span>
                            <small>{fileSize(file.size)}</small>
                          </a>
                        ))}
                        {record.files.length > 1 && (
                          <a className="orders-zip-link" href={api.orderExportZipUrl(record.id)} download={record.zipName}>
                            <PlannerIcon name="download" size={13} />打包下载全部
                          </a>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
