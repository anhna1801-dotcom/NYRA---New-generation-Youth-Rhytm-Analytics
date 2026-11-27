/* NYRA — JavaScript thuần.
   Hai nguồn dữ liệu tách biệt, không trộn lẫn:
   - Check-in cá nhân (localStorage, khóa nyra.v2.checkins): Tự đánh giá sinh hoạt và biểu đồ Bảng điều khiển.
   - Dữ liệu khảo sát (nhúng sẵn, ẩn danh): Báo cáo nghiên cứu. */
'use strict';
(function (G) {
  // ---------- pure logic: personal check-ins (exported for Node tests) ----------
  const pad = n => String(n).padStart(2, '0');
  const fmtTime = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  const dur = m => Math.floor(m / 60) + ' giờ' + (m % 60 ? ' ' + (m % 60) + ' phút' : '');
  const KEYRE = /^\d{4}-\d{2}-\d{2}$/;
  const dateKey = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  function lastDays(n, endKey) { const e = parseKey(endKey); return Array.from({ length: n }, (_, i) => dateKey(new Date(e.getFullYear(), e.getMonth(), e.getDate() - (n - 1 - i)))); }
  function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function bedtimeSpread(beds) {       // re-centre at 18:00; median absolute deviation
    if (beds.length < 5) return null;
    const x = beds.map(b => (b - 1080 + 1440) % 1440), m = median(x);
    return median(x.map(v => Math.abs(v - m)));
  }
  function ratingSummary(recs, f) {    // ordinal: counts + median, never a mean
    const v = recs.map(r => r[f]).filter(Number.isInteger), counts = [0, 0, 0, 0, 0];
    v.forEach(x => { if (x >= 1 && x <= 5) counts[x - 1]++; });
    return { n: v.length, counts, median: median(v) };
  }
  const sanitize = o => { const r = {}; if (o && typeof o === 'object') Object.entries(o).forEach(([k, v]) => { if (KEYRE.test(k) && v && typeof v === 'object') r[k] = v; }); return r; };

  // Input rules from report §2.5.4: caffeine 0–1200 mg, sleep 0–24 h, quality and focus 1–5; time required when caffeine > 0.
  const MG_MAX = 1200, CAF_CUTOFF = 15 * 60;
  function validateEntry(e) {          // e: {date, mg, time (minutes|null), sleepH, quality, focus}
    const errors = [];
    if (!e.date || !KEYRE.test(e.date)) errors.push('Chọn ngày được đánh giá.');
    else if (e.today && e.date > e.today) errors.push('Không thể đánh giá một ngày trong tương lai.');
    if (e.mg === null || !Number.isFinite(e.mg) || e.mg < 0 || e.mg > MG_MAX) errors.push('Nhập lượng caffeine từ 0 đến 1200 mg.');
    if (e.sleepH === null || !Number.isFinite(e.sleepH) || e.sleepH < 0 || e.sleepH > 24) errors.push('Nhập thời lượng ngủ từ 0 đến 24 giờ.');
    if (e.mg > 0 && !Number.isInteger(e.time)) errors.push('Chọn thời điểm sử dụng caffeine hợp lệ.');
    if (!Number.isInteger(e.quality) || e.quality < 1 || e.quality > 5) errors.push('Chọn chất lượng giấc ngủ từ 1 đến 5.');
    if (!Number.isInteger(e.focus) || e.focus < 1 || e.focus > 5) errors.push('Chọn mức tập trung từ 1 đến 5.');
    return errors;
  }
  // Preserve the record schema, but clear legacy fields that the current form no longer collects.
  // This prevents old energy/mood/context/bedtime values from silently affecting a new assessment.
  function buildRecord(e, old) {
    const r = Object.assign({}, old || {});
    r.bed = null; r.wake = null; r.energy = null; r.mood = null; r.ctx = [];
    r.sleepMin = Math.round(e.sleepH * 60); r.quality = e.quality; r.conc = e.focus;
    r.caf = e.mg > 0 ? 'yes' : 'none'; r.cafMg = Math.round(e.mg); r.cafTime = e.mg > 0 ? e.time : null; r.updated = Date.now();
    return r;
  }
  function sleepBand(min) {
    if (!Number.isInteger(min)) return null;
    if (min < 360) return 'under6';
    if (min < 480) return '6to8';
    return min <= 600 ? '8to10' : 'over10';
  }
  const BAND_LABEL = { under6: '< 6 giờ', '6to8': '6 – < 8 giờ', '8to10': '8–10 giờ', over10: '> 10 giờ' };
  const ratingLow = v => Number.isInteger(v) && v <= 2;

  // ---------- explainable personal assessment engine ----------
  // These rules describe reported data only. They do not infer medical causes or predict performance.
  const RATINGS = { quality: 'Chất lượng giấc ngủ', conc: 'Mức tập trung tự đánh giá' };
  const WHY = ' Đây là phân tích mô tả theo quy tắc của NYRA, không phải chẩn đoán hay kết luận nguyên nhân.';
  const validRating = v => Number.isInteger(v) && v >= 1 && v <= 5;
  const safeMinutes = v => Number.isInteger(v) && v >= 0 && v <= 1440;

  function dailyProfile(rec) {
    if (!rec || typeof rec !== 'object') return null;
    const sleepMin = Number.isInteger(rec.sleepMin) && rec.sleepMin >= 0 && rec.sleepMin <= 1440 ? rec.sleepMin : null;
    const quality = validRating(rec.quality) ? rec.quality : null;
    const focus = validRating(rec.conc) ? rec.conc : null;
    const caffeineMg = rec.caf === 'none' ? 0 : (rec.caf === 'yes' && Number.isFinite(rec.cafMg) && rec.cafMg >= 0 ? rec.cafMg : null);
    const caffeineTime = rec.caf === 'yes' && safeMinutes(rec.cafTime) ? rec.cafTime : null;
    return {
      sleepMin, sleepH: sleepMin === null ? null : sleepMin / 60,
      sleepBand: sleepBand(sleepMin), quality, focus,
      caffeineMg, caffeineTime,
      caffeineUsed: caffeineMg !== null && caffeineMg > 0
    };
  }

  function dailyFindings(rec) {
    const d = dailyProfile(rec);
    if (!d) return { profile: null, findings: [], combined: 'Chưa có dữ liệu để đánh giá.' };
    const F = [];
    if (d.sleepMin !== null) {
      const h = fmt(d.sleepH, 1);
      let type = 'ok', desc = '';
      if (d.sleepMin < 360) {
        type = 'warning';
        desc = `Bạn ghi nhận ${h} giờ ngủ, thuộc nhóm dưới 6 giờ. Đây là khoảng thấp hơn đáng kể so với mốc tham khảo 8–10 giờ dành cho thanh thiếu niên.`;
      } else if (d.sleepMin < 480) {
        type = 'warning';
        desc = `Bạn ghi nhận ${h} giờ ngủ, thấp hơn mốc 8 giờ ở đầu dưới của khoảng tham khảo 8–10 giờ.`;
      } else if (d.sleepMin <= 600) {
        desc = `Bạn ghi nhận ${h} giờ ngủ, nằm trong khoảng tham khảo 8–10 giờ.`;
      } else {
        type = 'neutral';
        desc = `Bạn ghi nhận ${h} giờ ngủ, cao hơn khoảng tham khảo 8–10 giờ. Chỉ riêng một ngày chưa đủ để kết luận đây là vấn đề; hãy đối chiếu thêm cảm giác sau khi thức dậy và các ngày khác.`;
      }
      F.push({ id: 'sleep', type, title: `Thời lượng ngủ · ${h} giờ`, desc });
    }
    if (d.quality !== null) {
      const type = d.quality <= 2 ? 'warning' : d.quality === 3 ? 'neutral' : 'ok';
      const desc = d.quality <= 2
        ? `Bạn tự chấm ${d.quality}/5. Chất lượng ngủ được ghi nhận thấp, dù thời lượng ngủ có thể dài hay ngắn; hãy theo dõi cảm giác khi thức dậy và thói quen trước giờ ngủ.`
        : d.quality === 3
          ? 'Bạn tự chấm 3/5, tức mức trung bình. Nên tiếp tục ghi nhận để xem đây là trạng thái nhất thời hay xu hướng lặp lại.'
          : `Bạn tự chấm ${d.quality}/5. Đây là đánh giá tích cực theo cảm nhận của bạn trong ngày này.`;
      F.push({ id: 'quality', type, title: `Chất lượng giấc ngủ · ${d.quality}/5`, desc });
    }
    if (d.focus !== null) {
      const type = d.focus <= 2 ? 'warning' : d.focus === 3 ? 'neutral' : 'ok';
      const desc = d.focus <= 2
        ? `Bạn tự chấm mức tập trung ${d.focus}/5. Đây là mức thấp trong thang tự đánh giá; cần xem đồng thời thời lượng ngủ, chất lượng ngủ và điều kiện học tập.`
        : d.focus === 3
          ? 'Bạn tự chấm 3/5. Mức tập trung ở khoảng giữa; nên quan sát thêm ở những ngày có lịch học và điều kiện khác nhau.'
          : `Bạn tự chấm mức tập trung ${d.focus}/5. Đây là đánh giá tích cực trong ngày được ghi nhận.`;
      F.push({ id: 'focus', type, title: `Mức tập trung · ${d.focus}/5`, desc });
    }
    if (d.caffeineMg !== null) {
      let type = d.caffeineMg > 100 ? 'warning' : d.caffeineMg > 0 ? 'neutral' : 'ok';
      let desc = d.caffeineMg === 0
        ? 'Bạn khai báo không sử dụng caffeine trong ngày này. Không cần bắt đầu sử dụng caffeine để học tập hoặc chống buồn ngủ.'
        : d.caffeineMg > 100
          ? `Bạn khai báo ${fmt(d.caffeineMg, 0)} mg, cao hơn mốc tham khảo 100 mg/ngày đang được NYRA hiển thị cho lứa tuổi 12–18. Mốc này không phải mục tiêu sử dụng hoặc bảo đảm an toàn cá nhân.`
          : `Bạn khai báo ${fmt(d.caffeineMg, 0)} mg. Việc thấp hơn mốc tham khảo không đồng nghĩa chắc chắn phù hợp với mọi cá nhân; không cần bổ sung caffeine để tăng tập trung.`;
      if (d.caffeineTime !== null) {
        desc += d.caffeineTime >= CAF_CUTOFF
          ? ` Lần sử dụng gần nhất lúc ${fmtTime(d.caffeineTime)}, từ 15:00 trở đi theo mốc sàng lọc của NYRA.`
          : ` Lần sử dụng gần nhất lúc ${fmtTime(d.caffeineTime)}, trước 15:00; thời điểm này không bảo đảm caffeine không ảnh hưởng đến giấc ngủ.`;
        if (d.caffeineTime >= CAF_CUTOFF) type = 'warning';
      }
      F.push({ id: 'caffeine', type, title: d.caffeineMg === 0 ? 'Caffeine · 0 mg' : `Caffeine · ${fmt(d.caffeineMg, 0)} mg`, desc });
    }

    let combined;
    const shortSleep = d.sleepMin !== null && d.sleepMin < 480;
    const poorQuality = d.quality !== null && d.quality <= 2;
    const lowFocus = d.focus !== null && d.focus <= 2;
    const adequateSleep = d.sleepMin !== null && d.sleepMin >= 480 && d.sleepMin <= 600;
    if (shortSleep && lowFocus) {
      combined = 'Trong bản ghi này, thời lượng ngủ dưới 8 giờ và mức tập trung tự đánh giá thấp cùng xuất hiện. NYRA ưu tiên xem lại thời gian nghỉ ngơi, đồng thời chia nhỏ nhiệm vụ học; dữ liệu một ngày không xác định yếu tố nào gây ra yếu tố còn lại.';
    } else if (poorQuality && lowFocus) {
      combined = 'Chất lượng ngủ và mức tập trung đều được tự đánh giá thấp. Đây là hai tín hiệu cần theo dõi song song; chưa đủ dữ liệu để xác định quan hệ nguyên nhân.';
    } else if (adequateSleep && lowFocus) {
      combined = 'Thời lượng ngủ nằm trong khoảng tham khảo nhưng mức tập trung tự đánh giá vẫn thấp. Vì NYRA chưa thu thập môi trường học, độ khó nhiệm vụ hay mức gián đoạn, nên cần xem xét các yếu tố này thay vì mặc định vấn đề nằm ở giấc ngủ.';
    } else if (shortSleep && d.focus !== null && d.focus >= 4) {
      combined = 'Bạn ghi nhận thời lượng ngủ dưới 8 giờ nhưng mức tập trung tự đánh giá vẫn cao trong ngày này. Không nên dùng một ngày có focus tốt để xem nhẹ thời lượng ngủ; hãy tiếp tục theo dõi các ngày tiếp theo.';
    } else if (poorQuality && d.sleepMin !== null && d.sleepMin >= 480) {
      combined = 'Thời lượng ngủ đạt từ 8 giờ trở lên nhưng chất lượng ngủ tự đánh giá thấp. Hai chỉ số này không giống nhau, vì vậy NYRA giữ chất lượng ngủ thành một điểm cần theo dõi riêng.';
    } else if (d.focus !== null && d.focus >= 4 && d.sleepMin !== null && d.sleepMin >= 480 && d.quality !== null && d.quality >= 4) {
      combined = 'Các chỉ số ngủ và tập trung được ghi nhận ở mức tích cực trong ngày này. NYRA không đề xuất thay đổi lớn; nên duy trì thói quen đang có và tiếp tục ghi dữ liệu để kiểm tra tính ổn định.';
    } else {
      combined = 'NYRA đã đối chiếu riêng thời lượng ngủ, chất lượng ngủ, mức tập trung và caffeine. Các chỉ số hiện chưa tạo thành một mẫu nổi bật đủ để kết luận; hãy xem từng chỉ số và tiếp tục check-in để hình thành xu hướng cá nhân.';
    }
    return { profile: d, findings: F, combined };
  }

  // Build an action list from only the fields collected by the current form.
  // It is a priority list for the day after the check-in, not an hourly timetable.
  function dayPlan(rec, trend) {
    if (!rec) return [];
    const d = dailyProfile(rec), items = [];
    if (!d) return items;
    const add = (id, priority, title, text, why) => items.push({ id, priority, title, text, why });

    if (d.sleepMin !== null && d.sleepMin < 480) {
      if (d.sleepMin < 360) {
        add('sleep', 5, 'Ưu tiên thời gian ngủ', 'Rà lại lịch buổi tối, chọn tối đa 1–2 nhiệm vụ học thật sự cần thiết và dừng việc học đủ sớm để dành thêm thời gian ngủ. Không thức khuya để học bù.', `Bản ghi cho thấy bạn ngủ ${fmt(d.sleepH, 1)} giờ, dưới 6 giờ.`);
      } else {
        add('sleep', 4, 'Điều chỉnh lịch buổi tối', 'Chọn một nhiệm vụ quan trọng, dời việc ít cấp bách nếu có thể và dành thêm thời gian cho giấc ngủ để hướng tới mốc tham khảo 8 giờ.', `Bản ghi cho thấy bạn ngủ ${fmt(d.sleepH, 1)} giờ, thấp hơn mốc 8 giờ.`);
      }
    } else if (d.sleepMin !== null && d.sleepMin > 600) {
      add('sleep-long', 2, 'Theo dõi cảm giác sau khi thức dậy', 'Ghi nhận xem sau khi ngủ bạn có cảm thấy tỉnh táo hay vẫn mệt; đối chiếu thêm vài ngày trước khi thay đổi lịch sinh hoạt.', `Bạn ghi nhận ${fmt(d.sleepH, 1)} giờ ngủ trong ngày này; một lần ghi chưa đủ để kết luận.`);
    }
    if (d.quality !== null && d.quality <= 2) {
      add('quality', 4, 'Tạo khoảng chuyển tiếp trước giờ ngủ', 'Dành một khoảng thư giãn trước khi ngủ, giảm hoạt động gây kích thích và giữ môi trường nghỉ ngơi yên tĩnh. Ngày mai ghi lại xem chất lượng ngủ tự đánh giá có thay đổi không.', `Chất lượng giấc ngủ được tự chấm ${d.quality}/5.`);
    }
    if (d.focus !== null && d.focus <= 2) {
      const text = d.sleepMin !== null && d.sleepMin < 480
        ? 'Bắt đầu bằng một nhiệm vụ nhỏ có hạn rõ ràng, học theo từng phiên ngắn và nghỉ giữa các phiên. Tránh xếp quá nhiều việc khó liên tiếp.'
        : 'Kiểm tra nơi học có yếu tố gây gián đoạn không; chọn một nhiệm vụ cụ thể, chia thành bước nhỏ và ghi lại yếu tố làm bạn mất tập trung.';
      add('focus', 3, 'Thiết kế phiên học dễ bắt đầu', text, `Mức tập trung tự đánh giá là ${d.focus}/5.`);
    }
    if (d.caffeineMg !== null && d.caffeineMg > 100) {
      add('caffeine-amount', 5, 'Không dùng thêm caffeine để kéo dài thời gian học', 'Không bổ sung thêm caffeine để chống buồn ngủ hoặc bù cho thời gian nghỉ thiếu. Ưu tiên nghỉ ngơi; trao đổi với người lớn tin cậy hoặc nhân viên y tế nếu có biểu hiện bất thường.', `Bạn khai báo ${fmt(d.caffeineMg, 0)} mg, cao hơn mốc tham khảo 100 mg/ngày đang được NYRA sử dụng.`);
    }
    if (d.caffeineTime !== null && d.caffeineTime >= CAF_CUTOFF) {
      add('caffeine-time', 4, 'Lưu ý thời điểm caffeine', 'Ngày tiếp theo, tránh dùng thêm caffeine vào chiều muộn hoặc buổi tối. Theo dõi giờ đi ngủ và cảm giác nghỉ ngơi, nhưng không xem đây là bằng chứng caffeine đã gây ra thay đổi.', `Lần sử dụng gần nhất được ghi nhận lúc ${fmtTime(d.caffeineTime)} (từ 15:00 trở đi theo mốc sàng lọc của NYRA).`);
    }

    // Longitudinal suggestions are used only when there are enough recent records.
    if (trend && Array.isArray(trend.suggestions)) {
      trend.suggestions.forEach(s => {
        if (!items.some(x => x.id === s.id || (s.id === 'sleep' && x.id === 'sleep'))) {
          add('trend-' + s.id, s.priority || 2, s.title || 'Theo dõi xu hướng cá nhân', s.text, s.why);
        }
      });
    }
    if (!items.length) {
      const strongSleep = d.sleepMin !== null && d.sleepMin >= 480 && d.sleepMin <= 600;
      const strongQuality = d.quality !== null && d.quality >= 4;
      const strongFocus = d.focus !== null && d.focus >= 4;
      if (strongSleep && strongQuality && strongFocus && d.caffeineMg === 0) {
        add('maintain', 1, 'Duy trì thói quen hiện tại', 'Giữ nhịp sinh hoạt và cách học đang phù hợp; không cần thêm thay đổi chỉ để tạo cảm giác phải tối ưu mọi thứ.', 'Các chỉ số ngủ, chất lượng ngủ và tập trung được ghi nhận tích cực; bạn khai báo không dùng caffeine.');
      } else {
        add('observe', 1, 'Tiếp tục ghi nhận để làm rõ xu hướng', 'Giữ lịch sinh hoạt ở mức phù hợp và ghi check-in vào ngày tiếp theo. Chưa nên thay đổi nhiều yếu tố cùng lúc vì dữ liệu hiện tại chưa chỉ ra một ưu tiên rõ ràng.', 'Các chỉ số chưa kích hoạt quy tắc ưu tiên cụ thể hoặc còn thiếu thông tin.');
      }
    }
    const rank = { sleep: 0, 'caffeine-amount': 1, quality: 2, 'caffeine-time': 3, focus: 4, 'sleep-long': 5, maintain: 6, observe: 7 };
    return items.sort((a, b) => b.priority - a.priority || (rank[a.id] ?? 99) - (rank[b.id] ?? 99)).slice(0, 3);
  }

  // Personal patterns over the 7/14 calendar days ending on the selected date.
  function assess(m, endKey) {
    const keys7 = lastDays(7, endKey), keys14 = lastDays(14, endKey);
    const r7 = keys7.map(k => m[k]).filter(r => r && typeof r === 'object');
    const r14 = keys14.map(k => m[k]).filter(r => r && typeof r === 'object');
    const F = [], S = [];
    const sleepRows = r7.filter(r => Number.isInteger(r.sleepMin) && r.sleepMin >= 0 && r.sleepMin <= 1440);
    const qualityRows = r7.filter(r => validRating(r.quality));
    const focusRows = r7.filter(r => validRating(r.conc));
    const caffeineRows = r7.filter(r => r.caf === 'none' || (r.caf === 'yes' && Number.isFinite(r.cafMg) && r.cafMg >= 0));
    const summary = {
      daysWithData: r7.length,
      sleepN: sleepRows.length, qualityN: qualityRows.length,
      focusN: focusRows.length, caffeineN: caffeineRows.length,
      daysWithCaffeine: caffeineRows.filter(r => r.caf === 'yes' && r.cafMg > 0).length
    };

    if (sleepRows.length >= 3) {
      const md = median(sleepRows.map(r => r.sleepMin));
      F.push({ id: 'sleep', text: `Trung vị thời lượng ngủ trong 7 ngày: ${dur(Math.round(md))} (${sleepRows.length} đêm có dữ liệu).` });
      if (md < 480) S.push({ id: 'sleep', priority: 4, title: 'Theo dõi thời lượng ngủ', text: 'Trong ngày tiếp theo, thử bảo vệ khoảng thời gian ngủ bằng cách giảm hoặc dời một việc ít cấp bách.', why: `Trung vị 7 ngày là ${dur(Math.round(md))}, thấp hơn 8 giờ.${WHY}` });
    }
    if (qualityRows.length >= 3) {
      const q = median(qualityRows.map(r => r.quality));
      F.push({ id: 'quality', text: `Trung vị chất lượng ngủ: ${q}/5 (${qualityRows.length} lần tự đánh giá).` });
      if (q <= 2) S.push({ id: 'quality', priority: 3, title: 'Theo dõi chất lượng giấc ngủ', text: 'Ghi lại giờ đi ngủ, thức dậy và cảm giác sau khi thức; thay đổi từng thói quen nhỏ để biết điều gì đi kèm với cải thiện.', why: `Trung vị chất lượng ngủ 7 ngày là ${q}/5.${WHY}` });
    }
    if (focusRows.length >= 3) {
      const f = median(focusRows.map(r => r.conc));
      F.push({ id: 'focus', text: `Trung vị mức tập trung: ${f}/5 (${focusRows.length} lần tự đánh giá).` });
      if (f <= 2) S.push({ id: 'focus', priority: 3, title: 'Theo dõi mức tập trung', text: 'Duy trì cách chia nhiệm vụ thành bước nhỏ; sau mỗi phiên học, ghi lại yếu tố gây gián đoạn nếu có.', why: `Trung vị mức tập trung 7 ngày là ${f}/5.${WHY}` });
    }
    if (caffeineRows.length >= 3) {
      const useDays = summary.daysWithCaffeine;
      const mgValues = caffeineRows.filter(r => r.caf === 'yes' && Number.isFinite(r.cafMg)).map(r => r.cafMg);
      const lateDays = caffeineRows.filter(r => r.caf === 'yes' && safeMinutes(r.cafTime) && r.cafTime >= CAF_CUTOFF).length;
      F.push({ id: 'caffeine', text: `Có ${useDays}/${caffeineRows.length} ngày có ghi nhận sử dụng caffeine; ${lateDays} ngày có lần sử dụng gần nhất từ 15:00 trở đi.${mgValues.length ? ` Trung vị lượng khai báo trong các ngày có dùng: ${fmt(median(mgValues), 0)} mg.` : ''}` });
      if (lateDays >= 3) S.push({ id: 'caffeine-time', priority: 3, title: 'Theo dõi thời điểm sử dụng caffeine', text: 'Ghi nhận thời điểm sử dụng và giờ đi ngủ trong các ngày tiếp theo; không kết luận quan hệ nhân quả chỉ từ các lần check-in.', why: `Có ${lateDays} ngày ghi nhận thời điểm sử dụng từ 15:00 trở đi trong cửa sổ 7 ngày.${WHY}` });
    }

    // Descriptive within-person comparison: low-sleep vs higher-sleep days.
    const paired = r14.filter(r => Number.isInteger(r.sleepMin) && validRating(r.conc));
    if (paired.length >= 6) {
      const midSleep = median(paired.map(r => r.sleepMin));
      const less = paired.filter(r => r.sleepMin < midSleep);
      const more = paired.filter(r => r.sleepMin >= midSleep);
      if (less.length >= 3 && more.length >= 3) {
        const a = median(less.map(r => r.conc)), b = median(more.map(r => r.conc));
        F.push({ id: 'sleep-focus', text: `Trong 14 ngày: trung vị tập trung ở các ngày ngủ dưới trung vị cá nhân (${dur(Math.round(midSleep))}) là ${a}/5 (${less.length} ngày); ở các ngày còn lại là ${b}/5 (${more.length} ngày). Đây chỉ là so sánh mô tả.` });
      }
    }

    // Descriptive comparison between days with and without caffeine; require at least 3 in each group.
    const caffeinePairs = r14.filter(r => (r.caf === 'none' || (r.caf === 'yes' && Number.isFinite(r.cafMg))) && validRating(r.conc));
    const withCaffeine = caffeinePairs.filter(r => r.caf === 'yes' && r.cafMg > 0);
    const withoutCaffeine = caffeinePairs.filter(r => r.caf === 'none' || (r.caf === 'yes' && r.cafMg === 0));
    if (withCaffeine.length >= 3 && withoutCaffeine.length >= 3) {
      F.push({ id: 'caffeine-focus', text: `Trong 14 ngày: trung vị tập trung ở ngày có ghi nhận caffeine là ${median(withCaffeine.map(r => r.conc))}/5 (${withCaffeine.length} ngày), so với ${median(withoutCaffeine.map(r => r.conc))}/5 ở ngày không dùng (${withoutCaffeine.length} ngày). Đây không phải bằng chứng caffeine làm tăng hoặc giảm tập trung.` });
    }

    if (r7.length < 3) {
      F.unshift({ id: 'data', text: `Mới có ${r7.length}/7 ngày được ghi nhận trong cửa sổ này. Chưa đủ 3 lần check-in để phân tích xu hướng cá nhân; NYRA chỉ hiển thị đánh giá từng ngày.` });
    } else {
      F.push({ id: 'coverage', text: `Độ phủ dữ liệu: ${r7.length}/7 ngày trong cửa sổ 7 ngày; các phép tính từng chỉ số chỉ dùng những ngày có giá trị hợp lệ của chỉ số đó.` });
    }
    return { ...summary, findings: F, suggestions: S, pairedN: paired.length, caffeineComparisonN: caffeinePairs.length };
  }

  // Dashboard aggregates from personal check-ins.
  const BANDS = ['under6', '6to8', '8to10', 'over10'];
  function dashboardStats(m) {
    const keys = Object.keys(m).sort(), recs = keys.map(k => m[k]);
    const cafKnown = recs.filter(r => r.caf === 'yes' || r.caf === 'none'), cafYes = cafKnown.filter(r => r.caf === 'yes').length;
    const sleeps = recs.map(r => r.sleepMin).filter(Number.isInteger), focus = recs.map(r => r.conc).filter(Number.isInteger);
    const bandCounts = BANDS.map(b => recs.filter(r => sleepBand(r.sleepMin) === b).length);
    const focusCounts = [1, 2, 3, 4, 5].map(v => focus.filter(x => x === v).length);
    const focusByBand = BANDS.map(b => { const v = recs.filter(r => sleepBand(r.sleepMin) === b && Number.isInteger(r.conc)).map(r => r.conc); return { n: v.length, median: median(v) }; });
    return { n: keys.length, first: keys[0] || null, last: keys[keys.length - 1] || null, cafKnown: cafKnown.length, cafYes, sleepMeanH: sleeps.length ? sleeps.reduce((a, b) => a + b, 0) / sleeps.length / 60 : null, sleepN: sleeps.length, focusMedian: median(focus), focusN: focus.length, bandCounts, focusCounts, focusByBand };
  }

  const api = { validateEntry, buildRecord, sleepBand, dailyProfile, dailyFindings, dayPlan, assess, dashboardStats, median, lastDays, bedtimeSpread, ratingSummary, sanitize, dateKey, MG_MAX };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }

  // ---------- browser ----------
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const el = (t, c, txt) => { const n = document.createElement(t); if (c) n.className = c; if (txt != null) n.textContent = txt; return n; };
  const PALETTE = { rose: '#C2677B', caramel: '#D3A27A', plum: '#8A4458', sand: '#E6D5C3', grid: 'rgba(110,80,80,.12)', text: '#5E4649' };
  let charts = {}, toastTimer;
  function notify(message) { const t = $('#toast'); t.textContent = message; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 4200); }

  // ---------- survey helpers (from the earlier NYRA version) ----------
  function norm(x) { return String(x ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim(); }
  function number(x) {
      if (x === null || x === undefined || String(x).trim() === '')
          return null; const v = Number(String(x).trim().replace(',', '.')); return Number.isFinite(v) ? v : null;
  }
  function ordinal(x) {
      let v = number(x); if (v !== null && v >= 1 && v <= 5)
          return v; const n = norm(x); if (n === 'rat kem')
          return 1; if (n === 'kem')
          return 2; if (n === 'binh thuong')
          return 3; if (n === 'tot')
          return 4; if (n === 'rat tot')
          return 5; return null;
  }
  function frequency(x) {
      let v = number(x); if (v !== null && v >= 0 && v <= 4)
          return v; const n = norm(x); if (n.includes('khong bao gio') || n.includes('khong su dung'))
          return 0; if (n.includes('hiem khi'))
          return 1; if (n.includes('thinh thoang'))
          return 2; if (n.includes('rat thuong xuyen'))
          return 4; if (n.includes('thuong xuyen'))
          return 3; return null;
  }
  function caffeineFreq(x) {
      let v = number(x); if (v !== null && v >= 0 && v <= 4)
          return v; const n = norm(x); if (n.includes('khong bao gio') || n.includes('khong su dung'))
          return 0; if (n.includes('1 ngay/'))
          return 1; if (n.includes('2-3 ngay/') || n.includes('2–3 ngay/'))
          return 2; if (n.includes('4-6 ngay/') || n.includes('4–6 ngay/'))
          return 3; if (n.includes('hang ngay'))
          return 4; return null;
  }
  function sleepValue(x) {
      let v = number(x); if (v !== null && v >= 0 && v <= 24)
          return v; const n = norm(x); if (n.includes('duoi 4'))
          return 3.5; if (n.includes('4-6') || n.includes('4–6'))
          return 5; if (n.includes('6-8') || n.includes('6–8'))
          return 7; if (n.includes('tren 8'))
          return 9; const m = n.match(/(\d+(?:[.,]\d+)?)\s*(?:gio|h)\b/); return m ? number(m[1]) : null;
  }
  function sleepBucket(s, raw) {
      const n = norm(raw); if (n.includes('duoi 4') || n.includes('4-6'))
          return '< 6 giờ'; if (n.includes('6-8'))
          return '6–8 giờ'; if (n.includes('tren 8'))
          return '> 8 giờ'; if (s === null)
          return 'Không rõ'; if (s < 6)
          return '< 6 giờ'; if (s <= 8)
          return '6–8 giờ'; return '> 8 giờ';
  }

  // ---------- survey data for the research report ----------
  // Derived from the Google Forms CSV (104 responses): [caffeine frequency 0–4, sleep answer, sleep quality 1–5, focus 1–5, column W = "Kém" (1) or not (0)].
  // Only the fields the report uses are kept; no timestamps, names, schools or free text.
  const SURVEY = [[2,"4-6 giờ",4,4,0],[2,"4-6 giờ",2,3,0],[2,"6-8 giờ",2,3,0],[3,"Dưới 4 giờ",2,3,1],[2,"4-6 giờ",3,3,1],[3,"4-6 giờ",4,2,1],[4,"4-6 giờ",3,3,1],[1,"4-6 giờ",3,3,1],[4,"4-6 giờ",5,3,1],[3,"Trên 8 giờ",5,3,1],[1,"Trên 8 giờ",5,3,1],[0,"4-6 giờ",5,3,1],[1,"4-6 giờ",5,3,1],[2,"4-6 giờ",4,3,1],[1,"4-6 giờ",4,3,1],[2,"4-6 giờ",4,1,1],[0,"6-8 giờ",3,3,1],[4,"4-6 giờ",3,2,1],[4,"4-6 giờ",4,3,1],[2,"6-8 giờ",5,3,1],[1,"Dưới 4 giờ",4,2,1],[1,"6-8 giờ",3,3,1],[2,"4-6 giờ",2,3,1],[3,"4-6 giờ",5,3,1],[3,"4-6 giờ",3,2,1],[3,"4-6 giờ",4,3,1],[2,"4-6 giờ",4,2,1],[4,"4-6 giờ",3,5,1],[2,"4-6 giờ",3,3,1],[1,"6-8 giờ",4,3,1],[1,"4-6 giờ",4,1,1],[2,"6-8 giờ",3,4,1],[2,"Dưới 4 giờ",1,3,1],[1,"6-8 giờ",3,3,1],[1,"4-6 giờ",5,3,1],[1,"6-8 giờ",4,3,1],[2,"4-6 giờ",3,3,1],[1,"4-6 giờ",3,4,1],[1,"6-8 giờ",4,3,1],[4,"6-8 giờ",5,3,1],[1,"6-8 giờ",5,3,1],[2,"6-8 giờ",4,3,1],[0,"Trên 8 giờ",4,4,1],[2,"6-8 giờ",4,3,1],[3,"4-6 giờ",1,4,1],[2,"4-6 giờ",3,3,1],[3,"6-8 giờ",3,3,1],[3,"4-6 giờ",3,2,1],[1,"4-6 giờ",4,2,1],[2,"Dưới 4 giờ",3,3,1],[1,"4-6 giờ",3,3,1],[3,"4-6 giờ",3,3,1],[2,"Trên 8 giờ",5,3,1],[3,"6-8 giờ",3,3,1],[0,"6-8 giờ",4,3,1],[2,"6-8 giờ",3,3,1],[2,"6-8 giờ",5,3,1],[1,"4-6 giờ",4,2,1],[1,"Trên 8 giờ",4,2,1],[1,"6-8 giờ",4,4,1],[2,"6-8 giờ",4,3,1],[2,"4-6 giờ",2,3,1],[1,"4-6 giờ",3,3,1],[1,"6-8 giờ",3,3,1],[3,"4-6 giờ",4,3,1],[2,"6-8 giờ",4,4,1],[3,"4-6 giờ",3,3,1],[0,"6-8 giờ",5,1,1],[0,"4-6 giờ",3,3,1],[2,"6-8 giờ",3,4,1],[3,"4-6 giờ",4,2,1],[4,"4-6 giờ",3,3,1],[1,"6-8 giờ",5,4,1],[1,"6-8 giờ",4,4,1],[3,"4-6 giờ",3,3,1],[0,"6-8 giờ",3,3,1],[2,"6-8 giờ",4,3,1],[1,"4-6 giờ",5,3,1],[3,"6-8 giờ",4,4,1],[1,"4-6 giờ",5,3,1],[2,"6-8 giờ",3,3,1],[4,"4-6 giờ",3,3,1],[2,"6-8 giờ",5,3,1],[1,"4-6 giờ",5,4,1],[1,"4-6 giờ",3,2,1],[2,"4-6 giờ",3,3,1],[3,"4-6 giờ",4,4,1],[1,"4-6 giờ",3,3,1],[2,"6-8 giờ",4,2,1],[2,"4-6 giờ",5,2,1],[1,"6-8 giờ",5,3,1],[1,"4-6 giờ",3,3,1],[4,"4-6 giờ",3,4,1],[3,"4-6 giờ",4,3,1],[2,"Trên 8 giờ",4,3,0],[4,"4-6 giờ",1,3,0],[4,"6-8 giờ",4,4,0],[2,"4-6 giờ",4,3,0],[0,"6-8 giờ",4,5,0],[2,"6-8 giờ",4,3,0],[3,"6-8 giờ",2,1,0],[1,"4-6 giờ",3,1,0],[1,"6-8 giờ",5,3,0],[1,"6-8 giờ",4,4,1]];
  const state = { type: 'real', name: 'Form Responses 1 (Google Forms)', rows: SURVEY.map(([caffeine, sleepRaw, quality, focus, pass]) => ({ caffeine, sleep: sleepValue(sleepRaw), sleepRaw, quality, focus, attentionPass: pass === 1 })) };
  function analysisRows() { return state.rows.filter(r => r.attentionPass === true); }
  function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
  function fmt(x, d = 2) { return x === null || !Number.isFinite(x) ? '—' : x.toLocaleString('vi-VN', { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function reportTable(id, headers, rows) {
      const target = $('#' + id);
      target.replaceChildren();
      const wrap = document.createElement('div'); wrap.className = 'report-table-wrap';
      const table = document.createElement('table'); table.className = 'report-table';
      const thead = document.createElement('thead'), hr = document.createElement('tr');
      headers.forEach(h => { const th = document.createElement('th'); th.textContent = h; hr.append(th); });
      thead.append(hr); table.append(thead);
      const tbody = document.createElement('tbody');
      rows.forEach(row => { const tr = document.createElement('tr'); row.forEach(cell => { const td = document.createElement('td'); td.textContent = String(cell); tr.append(td); }); tbody.append(tr); });
      table.append(tbody); wrap.append(table); target.append(wrap);
  }
  function reportPercent(num, den) { return den ? fmt(num * 100 / den, 1) + '%' : 'Chưa xác định'; }
  function reportMean(arr) { return arr.length ? fmt(mean(arr), 2) : 'Chưa xác định'; }
  function reportStatsPair(rows, key) {
      const vals = rows.map(r => r[key]).filter(Number.isFinite);
      return { n: vals.length, average: reportMean(vals) };
  }
  function renderReport() {
      const rows = analysisRows(), n = state.rows.length, approved = rows.length;
      const caffeineRows = rows.filter(r => Number.isFinite(r.caffeine));
      const sleepRows = rows.filter(r => Number.isFinite(r.sleep));
      const focusRows = rows.filter(r => Number.isInteger(r.focus) && r.focus >= 1 && r.focus <= 5);
      const using = caffeineRows.filter(r => r.caffeine > 0).length;
      const complete = approved;
      const sleepMean = reportMean(sleepRows.map(r => r.sleep));
      const focusMean = reportMean(focusRows.map(r => r.focus));
      const noData = 'Chưa xác định (không có trường dữ liệu được nhận diện)';
      $('#reportOrigin').textContent = state.type === 'sample' ? 'NGUỒN: 100 BẢN GHI MÔ PHỎNG' : `NGUỒN: CSV KHẢO SÁT — ${state.name}`;
      $('#reportDate').textContent = 'Ngày tổng hợp: ' + new Date().toLocaleDateString('vi-VN');
      $('#reportWarning').textContent = state.type === 'sample' ? 'ĐÂY LÀ DỮ LIỆU MÔ PHỎNG: Mọi con số phía dưới chỉ minh họa cách tính, không phải kết quả khảo sát thực tế.' : 'Dữ liệu lấy từ tệp CSV khảo sát và được nhúng sẵn vào website (chỉ giữ các trường cần cho phân tích, không có thông tin định danh); website chưa xác thực phạm vi lấy mẫu hoặc tính đại diện của các phiếu.';
      $('#reportDataSource').textContent = state.type === 'sample' ? `Tập có ${n} phiếu mô phỏng, không có cột W nên quy tắc chọn “Kém” chưa được áp dụng. Kết quả chỉ minh họa.` : `Tổng cộng ${n} phiếu CSV; ${approved} phiếu hợp lệ vì cột W chọn “Kém”; ${n-approved} phiếu còn lại không hợp lệ và không tham gia các phép tính. CSV gốc vẫn được giữ nguyên. Dữ liệu thiếu không được tự điền.`;
      reportTable('reportOverview', ['Chỉ số thống kê','Kết quả'], [
          ['Tổng số phiếu khảo sát', n], ['Số phiếu hợp lệ (cột W = Kém)', state.type === 'sample' ? 'Không áp dụng (dữ liệu mẫu)' : complete],
          ['Tỷ lệ có sử dụng caffeine', reportPercent(using,caffeineRows.length) + ` (mẫu số ${caffeineRows.length})`],
          ['Thời lượng ngủ TB ước tính', sleepMean === 'Chưa xác định' ? sleepMean : sleepMean+' giờ'],
          ['Mức tập trung TB', focusMean === 'Chưa xác định' ? focusMean : focusMean+'/5'],
          ['Số phiếu hợp lệ thiếu điểm tập trung', approved-focusRows.length],
          ['Số phiếu không hợp lệ theo cột W', state.type === 'sample' ? 'Không áp dụng' : n-approved]
      ]);
      const freqCounts = [0,1,2,3,4].map(k => caffeineRows.filter(r => r.caffeine === k).length);
      const maxFreq = Math.max(...freqCounts);
      const commonFreq = caffeineRows.length && maxFreq ? freqCounts.map((v,i) => v === maxFreq ? i+'/4' : null).filter(Boolean).join(', ') : 'Chưa xác định';
      reportTable('reportCaffeine', ['Chỉ số','Kết quả'], [
          ['Có sử dụng caffeine', using + ' phiếu'], ['Tỷ lệ sử dụng', reportPercent(using,caffeineRows.length) + ` (mẫu số ${caffeineRows.length})`],
          ['Loại đồ uống phổ biến nhất', noData], ['Tần suất sử dụng phổ biến', commonFreq], ['Thời điểm sử dụng phổ biến', noData]
      ]);
      $('#reportCaffeineText').textContent = `Mức 0–4 là mã tần suất trong CSV, không phải lượng mg. Nhóm có dùng chiếm ${reportPercent(using,caffeineRows.length)} trong số phiếu có tần suất caffeine hợp lệ. Chưa có dữ liệu đã chuẩn hóa để kết luận loại đồ uống hoặc giờ sử dụng phổ biến.`;
      const sleepBins = ['< 6 giờ','6–8 giờ','> 8 giờ'];
      const sleepCounts = sleepBins.map(bucket => rows.filter(r => Number.isFinite(r.sleep) && sleepBucket(r.sleep,r.sleepRaw) === bucket).length);
      reportTable('reportSleep', ['Nhóm thời lượng ngủ','Số lượng','Tỷ lệ trong phiếu có giờ ngủ hợp lệ'], sleepBins.map((b,i) => [b,sleepCounts[i],reportPercent(sleepCounts[i],sleepRows.length)]));
      $('#reportSleepText').textContent = `Thời lượng ngủ trung bình ước tính: ${sleepMean}${sleepMean === 'Chưa xác định' ? '' : ' giờ'}. Số bản ghi có giá trị giờ ngủ hợp lệ: ${sleepRows.length}.`;
      const focusValues = focusRows.map(r => r.focus), focusCounts = [1,2,3,4,5].map(k => focusValues.filter(v => v === k).length);
      const most = focusRows.length ? Math.max(...focusCounts) : 0;
      reportTable('reportFocus', ['Chỉ số','Kết quả'], [
          ['Điểm tập trung TB',focusMean === 'Chưa xác định' ? focusMean : focusMean+'/5'],
          ['Điểm thấp nhất',focusRows.length ? Math.min(...focusValues) : 'Chưa xác định'],
          ['Điểm cao nhất',focusRows.length ? Math.max(...focusValues) : 'Chưa xác định'],
          ['Mức xuất hiện nhiều nhất',most ? focusCounts.map((c,i) => c===most ? String(i+1) : null).filter(Boolean).join(', ') : 'Chưa xác định'],
          ['Số câu trả lời hợp lệ',focusRows.length]
      ]);
      const csGroups = [
          { name:'Không sử dụng caffeine', records: rows.filter(r => r.caffeine === 0 && Number.isFinite(r.sleep)) },
          { name:'Có sử dụng caffeine', records: rows.filter(r => Number.isFinite(r.caffeine) && r.caffeine > 0 && Number.isFinite(r.sleep)) }
      ];
      reportTable('reportRelationCS', ['Nhóm','Cặp dữ liệu hợp lệ','Giờ ngủ TB ước tính'], csGroups.map(g => [g.name,g.records.length,reportStatsPair(g.records,'sleep').average]));
      $('#reportRelationCSText').textContent = 'Bảng so sánh trung bình mô tả giữa hai nhóm; không chứng minh caffeine làm thay đổi giấc ngủ. Không có dữ liệu thời điểm dùng caffeine trong cấu trúc đã chuẩn hóa.';
      const sfGroups = sleepBins.map(label => ({name:label,records:rows.filter(r => Number.isFinite(r.sleep) && Number.isInteger(r.focus) && r.focus>=1 && r.focus<=5 && sleepBucket(r.sleep,r.sleepRaw)===label)}));
      reportTable('reportRelationSF', ['Nhóm ngủ','Cặp dữ liệu hợp lệ','Điểm tập trung TB /5'], sfGroups.map(g => [g.name,g.records.length,reportStatsPair(g.records,'focus').average]));
      $('#reportRelationSFText').textContent = 'Điểm tập trung là tự đánh giá; khác biệt giữa nhóm chỉ là xu hướng mô tả, chưa có kiểm định thống kê hay điều chỉnh yếu tố gây nhiễu.';
      const cfGroups = [
          {name:'Không sử dụng caffeine',records:rows.filter(r => r.caffeine === 0 && Number.isInteger(r.focus) && r.focus>=1 && r.focus<=5)},
          {name:'Có sử dụng caffeine',records:rows.filter(r => Number.isFinite(r.caffeine) && r.caffeine > 0 && Number.isInteger(r.focus) && r.focus>=1 && r.focus<=5)}
      ];
      reportTable('reportRelationCF',['Nhóm','Cặp dữ liệu hợp lệ','Điểm tập trung TB /5'],cfGroups.map(g=>[g.name,g.records.length,reportStatsPair(g.records,'focus').average]));
      $('#reportRelationCFText').textContent = 'Các nhóm được xác định từ tần suất caffeine 0–4. Chưa đủ thông tin để phân tích mức tiêu thụ theo mg hoặc thời điểm sử dụng.';
      const combined = [];
      for(const caffeineGroup of [{name:'Không dùng',predicate:r=>r.caffeine===0},{name:'Có dùng',predicate:r=>Number.isFinite(r.caffeine)&&r.caffeine>0}]) {
          for(const sleepGroup of sleepBins) {
              const group = rows.filter(r => caffeineGroup.predicate(r) && Number.isFinite(r.sleep) && sleepBucket(r.sleep,r.sleepRaw)===sleepGroup && Number.isInteger(r.focus) && r.focus>=1 && r.focus<=5);
              combined.push([caffeineGroup.name,sleepGroup,group.length,reportStatsPair(group,'focus').average]);
          }
      }
      reportTable('reportRelationAll',['Nhóm caffeine','Nhóm ngủ','Cặp hợp lệ','Điểm tập trung TB /5'],combined);
      $('#reportRelationAllText').textContent = 'Bảng nhóm chéo ba biến; những ô không có dữ liệu được đánh dấu “Chưa xác định”. Không phải mô hình hồi quy đa biến, kiểm định thống kê hay dự báo.';
      $('#reportConclusion').textContent = state.type === 'sample'
        ? 'Phiên bản này minh họa quy trình tổng hợp, thống kê và đối chiếu các biến bằng dữ liệu mô phỏng. Không được dùng các kết quả số trong báo cáo này làm bằng chứng khoa học về học sinh thực tế.'
        : 'Hệ thống đã tổng hợp thống kê mô tả, so sánh các nhóm caffeine, giấc ngủ và tập trung từ tệp CSV khảo sát. Những số liệu này phản ánh mẫu dữ liệu hiện có; chưa đủ cơ sở suy luận nhân quả, tính đại diện toàn tỉnh hoặc dự báo cá nhân.';
  }

  // ---------- storage: personal check-ins only ----------
  const KEY = 'nyra.v2.checkins', RKEY = 'nyra.v2.reflections';
  let mem = {}, refl = {}, storageOk = true, lastDeleted = null, selDate = null;
  function load() { try { mem = sanitize(JSON.parse(localStorage.getItem(KEY))); } catch (e) { mem = {}; storageOk = false; } try { const r = JSON.parse(localStorage.getItem(RKEY)); refl = r && typeof r === 'object' && !Array.isArray(r) ? r : {}; } catch (e) { refl = {}; } }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(mem)); storageOk = true; } catch (e) { storageOk = false; notify('Trình duyệt đang chặn lưu trữ cục bộ: dữ liệu chỉ giữ đến khi đóng trang.'); } return storageOk; }
  function saveRefl() { try { localStorage.setItem(RKEY, JSON.stringify(refl)); return true; } catch (e) { return false; } }
  const today = () => dateKey(new Date());
  const dmy = k => { const d = parseKey(k); return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(); };
  const longDate = k => parseKey(k).toLocaleDateString('vi-VN', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' });

  // ---------- charts ----------
  function chartOptions(extra = {}) { return { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: PALETTE.text, font: { family: 'Montserrat', size: 11 }, boxWidth: 11 } }, tooltip: { backgroundColor: '#4A2E35', titleColor: '#FFF6EE', bodyColor: '#F6E3DF' } }, scales: { x: { grid: { color: PALETTE.grid }, ticks: { color: PALETTE.text } }, y: { grid: { color: PALETTE.grid }, ticks: { color: PALETTE.text } } }, ...extra }; }
  function setChart(id, config) { if (typeof Chart === 'undefined') return; charts[id]?.destroy(); charts[id] = new Chart($('#' + id), config); }
  function chartEmpty(id, msg) { const box = $('#' + id).parentElement; let e = box.querySelector('.chart-empty'); if (!msg) { e?.remove(); return; } if (!e) { e = el('div', 'chart-empty'); box.append(e); } e.textContent = msg; }
  const countAxis = t => ({ ...chartOptions().scales, y: { ...chartOptions().scales.y, beginAtZero: true, ticks: { color: PALETTE.text, precision: 0 }, title: { display: true, text: t, color: PALETTE.text } } });

  function renderDashboard() {
    const s = dashboardStats(mem);
    $('#kpiN').textContent = s.n.toLocaleString('vi-VN');
    $('#kpiNSub').textContent = s.n ? 'Từ ' + dmy(s.first) + ' đến ' + dmy(s.last) : 'Chưa có check-in';
    $('#kpiCaffeine').textContent = s.cafKnown ? fmt(100 * s.cafYes / s.cafKnown, 1) + '%' : '—';
    $('#kpiCaffeineSub').textContent = s.cafKnown ? 'Ngày có dùng: ' + s.cafYes + '/' + s.cafKnown + ' ngày có ghi' : 'Tỷ lệ ngày có dùng';
    $('#kpiSleep').textContent = s.sleepN ? fmt(s.sleepMeanH, 1) + ' giờ' : '—';
    $('#kpiSleepSub').textContent = s.sleepN ? 'Trung bình ' + s.sleepN + ' đêm đã ghi' : 'Trung bình các ngày đã ghi';
    $('#kpiFocus').textContent = s.focusN ? fmt(s.focusMedian, s.focusMedian % 1 ? 1 : 0) + ' / 5' : '—';
    $('#kpiFocusSub').textContent = s.focusN ? 'Tự đánh giá / 5 · ' + s.focusN + ' ngày' : 'Tự đánh giá / 5';
    $('#dataNotice').textContent = !s.n ? 'Chưa có check-in nào. Vào “Tự đánh giá sinh hoạt” để ghi ngày đầu tiên; các biểu đồ dưới đây sẽ được tính từ dữ liệu bạn nhập.'
      : 'Biểu đồ được tính từ ' + s.n + ' check-in bạn đã lưu trên thiết bị này. Đây là dữ liệu cá nhân, không phải kết quả khảo sát (kết quả khảo sát nằm ở Báo cáo nghiên cứu).' + (s.n < 7 ? ' Dưới 7 ngày: chỉ nên xem như mô tả ban đầu.' : '');
    if (typeof Chart === 'undefined') { notify('Không tải được thư viện biểu đồ. Hãy kiểm tra kết nối Internet để hiển thị biểu đồ.'); return; }
    const none = 'Chưa có dữ liệu. Hãy lưu check-in ở trang Tự đánh giá sinh hoạt.';
    setChart('caffeineChart', { type: 'doughnut', data: { labels: ['Ngày có dùng', 'Ngày không dùng'], datasets: [{ data: [s.cafYes, s.cafKnown - s.cafYes], backgroundColor: [PALETTE.rose, PALETTE.sand], borderWidth: 0, hoverOffset: 7 }] }, options: { ...chartOptions(), cutout: '68%', scales: {}, plugins: { ...chartOptions().plugins, legend: { position: 'right', labels: { color: PALETTE.text, boxWidth: 12, padding: 16 } } } } });
    chartEmpty('caffeineChart', s.cafKnown ? '' : none);
    setChart('sleepChart', { type: 'bar', data: { labels: BANDS.map(b => BAND_LABEL[b]), datasets: [{ label: 'Số ngày', data: s.bandCounts, backgroundColor: BANDS.map(b => b === '8to10' ? PALETTE.plum : PALETTE.rose), borderRadius: 7, maxBarThickness: 83 }] }, options: { ...chartOptions(), plugins: { ...chartOptions().plugins, legend: { display: false } }, scales: countAxis('Số ngày') } });
    chartEmpty('sleepChart', s.sleepN ? '' : none);
    setChart('focusChart', { type: 'bar', data: { labels: ['1', '2', '3', '4', '5'], datasets: [{ label: 'Số ngày', data: s.focusCounts, backgroundColor: PALETTE.caramel, borderRadius: 7, maxBarThickness: 70 }] }, options: { ...chartOptions(), plugins: { ...chartOptions().plugins, legend: { display: false } }, scales: { ...countAxis('Số ngày'), x: { ...chartOptions().scales.x, title: { display: true, text: 'Mức tập trung tự đánh giá (1–5)', color: PALETTE.text } } } } });
    chartEmpty('focusChart', s.focusN ? '' : none);
    setChart('focusSleepChart', { type: 'bar', data: { labels: BANDS.map((b, i) => BAND_LABEL[b] + ' (n=' + s.focusByBand[i].n + ')'), datasets: [{ label: 'Trung vị mức tập trung', data: s.focusByBand.map(g => g.median), backgroundColor: PALETTE.plum, borderRadius: 7, maxBarThickness: 83 }] }, options: { ...chartOptions(), plugins: { ...chartOptions().plugins, legend: { display: false } }, scales: { ...chartOptions().scales, y: { ...chartOptions().scales.y, min: 0, max: 5, ticks: { color: PALETTE.text, stepSize: 1 }, title: { display: true, text: 'Trung vị / 5', color: PALETTE.text } } } } });
    chartEmpty('focusSleepChart', s.focusByBand.some(g => g.n) ? '' : none);
  }

  // ---------- personal assessment (date-specific) ----------
  function readForm() {
    const num = v => { const x = String(v).trim().replace(',', '.'); return x === '' ? null : Number(x); };
    const hh = $('#aTimeH').value, mm = $('#aTimeM').value, mg = num($('#aCaffeine').value);
    const time = hh !== '' && mm !== '' ? +hh * 60 + +mm : null;
    return { date: $('#aDate').value, today: today(), mg, time, sleepH: num($('#aSleep').value), quality: num($('#aQuality').value), focus: num($('#aFocus').value) };
  }
  function syncCaffeine() {
    const none = String($('#aCaffeine').value).trim() !== '' && Number($('#aCaffeine').value) === 0;
    $('#timeField').hidden = none;
    if (none) { $('#aTimeH').value = ''; $('#aTimeM').value = ''; }
  }
  function buildTimeOptions() {
    const h = $('#aTimeH'), m = $('#aTimeM');
    h.add(new Option('Giờ', '')); for (let i = 0; i < 24; i++) h.add(new Option(pad(i), String(i)));
    m.add(new Option('Phút', '')); for (let i = 0; i < 60; i += 5) m.add(new Option(pad(i), String(i)));
    $('#aCaffeine').addEventListener('input', syncCaffeine);
  }
  function fillForm(k) {
    const r = mem[k]; $('#aDate').value = k;
    const mg = r && r.caf ? (r.caf === 'none' ? 0 : r.cafMg) : null;
    $('#aCaffeine').value = mg === null || mg === undefined ? '' : mg;
    const ct = r && Number.isInteger(r.cafTime) ? r.cafTime : null;
    $('#aTimeH').value = ct === null ? '' : String(Math.floor(ct / 60));
    const mi = ct === null ? '' : ct % 60; if (mi !== '' && mi % 5) { const o = new Option(pad(mi), String(mi)); $('#aTimeM').add(o); }
    $('#aTimeM').value = mi === '' ? '' : String(mi);
    syncCaffeine();
    $('#aSleep').value = r && Number.isInteger(r.sleepMin) ? +(r.sleepMin / 60).toFixed(2) : '';
    $('#aQuality').value = r && Number.isInteger(r.quality) ? String(r.quality) : '';
    $('#aFocus').value = r && Number.isInteger(r.conc) ? String(r.conc) : '';
    $('#dateNote').textContent = r ? 'Ngày ' + dmy(k) + ' đã có check-in. Lưu sẽ cập nhật bản ghi này.' : 'Chưa có check-in cho ngày ' + dmy(k) + '.';
  }
  function setAssessmentStep(showResult) {
    const input = $('#assessmentInputPanel'), output = $('#assessmentOutputPanel');
    input.hidden = showResult; output.hidden = !showResult;
    $('#assessmentLayout').classList.toggle('show-results', showResult);
    (showResult ? output : input).scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function addGuidance(title, description) { const g = el('div', 'guidance-item'); g.append(el('h3', '', title), el('p', '', description)); $('#caffeineGuidance').append(g); }
  // Render one date-specific assessment plus the trend analysis for the preceding 7/14 days.
  function showResult(k) {
    const r = mem[k]; if (!r) return;
    selDate = k;
    const daily = dailyFindings(r), d = daily.profile;
    const trend = assess(mem, k);
    const next = dateKey(new Date(parseKey(k).getFullYear(), parseKey(k).getMonth(), parseKey(k).getDate() + 1));
    const caffeine = d ? d.caffeineMg : null;
    const timeValue = d && d.caffeineTime !== null ? fmtTime(d.caffeineTime) : '';

    $('#resultDateLabel').textContent = 'Ngày ' + dmy(k) + ' · phân tích theo dữ liệu bạn đã ghi';
    const root = $('#assessmentResult'), sum = el('div', 'result-summary');
    sum.append(
      el('h3', '', 'Hồ sơ sinh hoạt ngày ' + dmy(k)),
      el('p', '', 'NYRA phân tích riêng từng chỉ số và đối chiếu các yếu tố cùng xuất hiện. Các nhận xét mô tả dữ liệu tự khai báo, không xác định nguyên nhân hoặc chẩn đoán.')
    );
    root.className = 'daily-assessment'; root.replaceChildren(sum);
    daily.findings.forEach(x => {
      const b = el('div', 'result-item ' + (x.type === 'warning' ? 'warning' : x.type === 'ok' ? 'ok' : 'neutral'));
      b.append(el('b', '', x.title), el('p', '', x.desc)); root.append(b);
    });
    const combined = el('div', 'result-summary result-combined');
    combined.append(el('h3', '', 'Nhận định kết hợp'), el('p', '', daily.combined));
    root.append(combined);

    // The personal pattern function is now part of the visible assessment flow.
    const pattern = el('div', 'result-summary result-pattern');
    pattern.append(el('h3', '', 'Đối chiếu với lịch sử cá nhân'));
    pattern.append(el('p', '', `${trend.daysWithData}/7 ngày có check-in trong cửa sổ kết thúc ngày ${dmy(k)}. Các xu hướng chỉ được tính khi từng chỉ số có đủ dữ liệu hợp lệ.`));
    if (trend.findings.length) {
      const ul = el('ul', 'pattern-list');
      trend.findings.forEach(f => ul.append(el('li', '', f.text)));
      pattern.append(ul);
    }
    if (!trend.suggestions.length && trend.daysWithData < 3) {
      pattern.append(el('p', 'plan-note', 'Hãy tiếp tục check-in trong những ngày tiếp theo. NYRA không tạo xu hướng khi dữ liệu còn quá ít.'));
    }
    root.append(pattern);

    // The plan is for the following day, not retroactively for the date assessed.
    const plan = dayPlan(r, trend), box = $('#dayPlan');
    box.replaceChildren(el('h3', '', 'Kế hoạch ưu tiên cho ngày ' + dmy(next)));
    box.append(el('p', 'plan-note', 'Kế hoạch được tạo từ các điểm cần chú ý trong check-in ngày ' + dmy(k) + ' và xu hướng đủ điều kiện từ lịch sử. Đây là danh sách ưu tiên, chưa phải thời biểu theo giờ vì NYRA chưa thu thập lịch học và nhiệm vụ cụ thể.'));
    if (!plan.length) box.append(el('p', 'plan-note', 'Chưa đủ dữ liệu để tạo gợi ý.'));
    else {
      const ol = el('ol', 'plan-list');
      plan.forEach((p, i) => {
        const li = el('li'), title = el('strong', '', `${i + 1}. ${p.title}`);
        li.append(title, el('p', '', p.text), el('p', 'plan-why', 'Căn cứ: ' + p.why));
        ol.append(li);
      });
      box.append(ol);
    }

    $('#caffeineGuidance').replaceChildren();
    addGuidance('Cách đọc thông tin caffeine', 'Lượng và thời điểm là dữ liệu tự khai báo. Mốc 100 mg/ngày và 15:00 chỉ là mốc tham khảo/sàng lọc đang dùng trong phiên bản NYRA, không phải ngưỡng bảo đảm an toàn cho từng cá nhân.');
    if (caffeine === 0) addGuidance('Theo dữ liệu bạn nhập', 'Bạn khai báo 0 mg trong ngày này. Không cần bắt đầu sử dụng caffeine để học tập hoặc chống buồn ngủ.');
    else if (caffeine !== null && caffeine > 100) addGuidance('Lưu ý về lượng đã dùng', `Bạn khai báo ${fmt(caffeine, 0)} mg trong ngày này, cao hơn mốc tham khảo 100 mg/ngày mà NYRA đang hiển thị. Không dùng thêm caffeine để kéo dài thời gian học; mốc tham khảo không thay thế tư vấn cá nhân.`);
    else if (caffeine !== null && caffeine > 0) addGuidance('Lưu ý về lượng đã dùng', `Bạn khai báo ${fmt(caffeine, 0)} mg trong ngày này. Thấp hơn mốc tham khảo không đồng nghĩa chắc chắn phù hợp với mọi cá nhân.`);
    if (timeValue) addGuidance('Thời điểm sử dụng gần nhất', d.caffeineTime >= CAF_CUTOFF ? `Lần gần nhất lúc ${timeValue}, từ 15:00 trở đi theo mốc sàng lọc của NYRA. Theo dõi thêm giờ ngủ và chất lượng nghỉ ngơi; không tự kết luận quan hệ nhân quả.` : `Lần gần nhất lúc ${timeValue}. Dùng trước 15:00 không bảo đảm không ảnh hưởng đến giấc ngủ; tác động còn tùy lượng dùng, thời gian và từng cá nhân.`);
    addGuidance('Giới hạn của đánh giá', 'NYRA hiện chưa thu thập lịch học, khối lượng nhiệm vụ, môi trường học, mức độ căng thẳng hoặc thời gian thức dậy. Vì vậy, hệ thống không thể lập thời khóa biểu chính xác hay xác định nguyên nhân khiến mức tập trung thay đổi.');
    renderPersonal();
  }
  function submitAssessment(ev) {
    ev.preventDefault();
    const e = readForm(), errors = validateEntry(e);
    if (errors.length) { notify('Chưa thể tạo đánh giá: ' + errors.join(' ')); return; }
    mem[e.date] = buildRecord(e, mem[e.date]); lastDeleted = null; save();
    showResult(e.date); setAssessmentStep(true); renderDashboard();
    notify('Đã lưu check-in và cập nhật đánh giá ngày ' + dmy(e.date) + '.');
  }
  function selectDate(k) {
    if (!KEYRE.test(k) || k > today()) k = today();
    selDate = k; fillForm(k);
    if (mem[k]) { showResult(k); setAssessmentStep(true); } else { setAssessmentStep(false); renderPersonal(); }
  }

  // ---------- personal area: patterns, history, weekly reflection, caffeine corner, my data ----------
  const summaryText = r => [Number.isInteger(r.sleepMin) ? 'Ngủ ' + dur(r.sleepMin) : null, Number.isInteger(r.quality) ? 'Chất lượng ngủ ' + r.quality + '/5' : null, Number.isInteger(r.conc) ? 'Tập trung ' + r.conc + '/5' : null, Number.isInteger(r.energy) ? 'Năng lượng ' + r.energy + '/5' : null,
    r.caf === 'none' ? 'Không dùng caffeine' : r.caf === 'yes' ? 'Caffeine' + (r.cafMg != null ? ' ' + r.cafMg + ' mg' : '') + (Number.isInteger(r.cafTime) ? ' lúc ' + fmtTime(r.cafTime) : '') : null].filter(Boolean).join(' · ') || 'Chỉ ghi chú bối cảnh';
  function panel(cls, title, sub) { const p = el('article', 'panel personal-panel ' + cls), h = el('div', 'panel-head'), d = el('div'); d.append(el('h2', '', title)); if (sub) d.append(el('p', '', sub)); h.append(d); p.append(h); return p; }
  function renderPersonal() {
    const area = $('#personalArea'), k = selDate || today(); area.replaceChildren();
    // Visible longitudinal analysis, anchored to the currently selected check-in date.
    const trend = assess(mem, k);
    const pp = panel('pattern-panel', 'Xu hướng cá nhân · 7–14 ngày', `Cửa sổ phân tích kết thúc ngày ${dmy(k)}; các chỉ số được tính riêng theo số bản ghi hợp lệ.`);
    const coverage = el('div', 'dataset-stats');
    [
      `Check-in: ${trend.daysWithData}/7 ngày`,
      `Giấc ngủ: ${trend.sleepN} bản ghi`,
      `Chất lượng ngủ: ${trend.qualityN} bản ghi`,
      `Tập trung: ${trend.focusN} bản ghi`,
      `Caffeine: ${trend.caffeineN} bản ghi`
    ].forEach(t => coverage.append(el('span', '', t)));
    pp.append(coverage);
    if (trend.findings.length) {
      const ul = el('ul', 'pattern-list');
      trend.findings.forEach(f => ul.append(el('li', '', f.text)));
      pp.append(ul);
    }
    if (trend.daysWithData < 3) pp.append(el('p', 'plan-note', 'Cần ít nhất 3 ngày có check-in để bắt đầu mô tả xu hướng 7 ngày. Với dữ liệu hiện có, chỉ nên đọc đánh giá từng ngày.'));
    if (trend.suggestions.length) {
      pp.append(el('h3', '', 'Điểm cần theo dõi'));
      const list = el('ul', 'pattern-list');
      trend.suggestions.forEach(s => list.append(el('li', '', `${s.title}: ${s.why}`)));
      pp.append(list);
    }
    area.append(pp);

    // history
    const hp = panel('history-panel', 'Check-in đã lưu', 'Dữ liệu chỉ nằm trong trình duyệt của thiết bị này.');
    if (lastDeleted) { const u = el('button', 'btn btn-subtle btn-small', 'Hoàn tác'); u.type = 'button'; u.onclick = () => { mem[lastDeleted.k] = lastDeleted.r; lastDeleted = null; save(); renderDashboard(); renderPersonal(); }; const p = el('p', 'undo-note', 'Đã xóa check-in ngày ' + dmy(lastDeleted.k) + '. '); p.append(u); hp.append(p); }
    const keys = Object.keys(mem).sort().reverse();
    if (!keys.length) hp.append(el('p', 'muted-text', 'Chưa có check-in nào. Khi bạn lưu, các ngày sẽ hiện ở đây.'));
    keys.forEach(key => { const row = el('div', 'hist' + (key === k ? ' current' : '')), t = el('div', 'hist-text'); t.append(el('strong', '', longDate(key)), el('small', '', summaryText(mem[key])));
      const v = el('button', 'btn btn-subtle btn-small', 'Xem'), ed = el('button', 'btn btn-subtle btn-small', 'Sửa'), de = el('button', 'btn btn-subtle btn-small', 'Xóa'); [v, ed, de].forEach(b => { b.type = 'button'; });
      v.onclick = () => selectDate(key);
      ed.onclick = () => { selDate = key; fillForm(key); setAssessmentStep(false); renderPersonal(); };
      de.onclick = () => { lastDeleted = { k: key, r: mem[key] }; delete mem[key]; save(); renderDashboard(); if (selDate === key) { fillForm(key); setAssessmentStep(false); } renderPersonal(); };
      row.append(t, v, ed, de); hp.append(row); });
    area.append(hp);
  }

  // ---------- navigation ----------
  function navigate(page) {
    if (!['dashboard', 'assessment', 'report'].includes(page)) return;
    $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + page));
    $$('.nav-link').forEach(n => n.classList.toggle('active', n.dataset.page === page));
    $('#breadcrumbPage').textContent = ({ dashboard: 'TỔNG QUAN', assessment: 'TỰ ĐÁNH GIÁ', report: 'BÁO CÁO NGHIÊN CỨU' })[page];
    closeMenu();
    if (page === 'dashboard') renderDashboard();
    setTimeout(() => Object.values(charts).forEach(c => c.resize()), 50);
  }
  function closeMenu() { $('#sidebar').classList.remove('open'); $('#sidebarOverlay').classList.remove('open'); }
  function init() {
    load();
    $('#brandLink').addEventListener('click', e => { e.preventDefault(); navigate('dashboard'); });
    $$('.nav-link').forEach(btn => btn.addEventListener('click', () => navigate(btn.dataset.page)));
    $('#hamburger').addEventListener('click', () => { $('#sidebar').classList.toggle('open'); $('#sidebarOverlay').classList.toggle('open'); });
    $('#sidebarOverlay').addEventListener('click', closeMenu);
    $('#assessmentForm').addEventListener('submit', submitAssessment);
    $('#editAssessmentBtn').addEventListener('click', () => { if (selDate) fillForm(selDate); setAssessmentStep(false); });
    $('#aDate').max = today();
    $('#aDate').addEventListener('change', () => selectDate($('#aDate').value));
    buildTimeOptions(); selDate = today(); fillForm(selDate); $('#assessmentInputPanel').hidden = false; $('#assessmentOutputPanel').hidden = true;
    renderPersonal(); renderDashboard(); renderReport();
    window.addEventListener('resize', () => { Object.values(charts).forEach(c => c?.resize()); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
