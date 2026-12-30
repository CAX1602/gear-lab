import json
import math
import sys
from collections import defaultdict

import ezdxf
from ezdxf.math import global_bspline_interpolation


def cross2(ax, ay, bx, by):
    return ax * by - ay * bx


def proper_cross(a, b, c, d):
    rx, ry = b[0] - a[0], b[1] - a[1]
    sx, sy = d[0] - c[0], d[1] - c[1]
    den = cross2(rx, ry, sx, sy)
    if abs(den) < 1e-12:
        return False
    qx, qy = c[0] - a[0], c[1] - a[1]
    t = cross2(qx, qy, sx, sy) / den
    u = cross2(qx, qy, rx, ry) / den
    return 1e-7 < t < 1 - 1e-7 and 1e-7 < u < 1 - 1e-7


def grid_cell_keys(minx, miny, maxx, maxy, cell):
    x0 = math.floor(minx / cell)
    x1 = math.floor(maxx / cell)
    y0 = math.floor(miny / cell)
    y1 = math.floor(maxy / cell)
    for gx in range(x0, x1 + 1):
        for gy in range(y0, y1 + 1):
            yield (gx, gy)


def self_intersects(poly):
    n = len(poly)
    segs = []
    allx = [p[0] for p in poly]
    ally = [p[1] for p in poly]
    cell = max(0.5, (max(allx) - min(allx)) / 40)
    buckets = defaultdict(list)
    for i in range(n):
        a = poly[i]
        b = poly[(i + 1) % n]
        segs.append((a, b, min(a[0], b[0]), max(a[0], b[0]), min(a[1], b[1]), max(a[1], b[1])))
        for key in grid_cell_keys(segs[i][2], segs[i][4], segs[i][3], segs[i][5], cell):
            buckets[key].append(i)
    seen = set()
    for ids in buckets.values():
        ln = len(ids)
        for ii in range(ln):
            i = ids[ii]
            for jj in range(ii + 1, ln):
                j = ids[jj]
                if i == j or abs(i - j) <= 1 or (i == 0 and j == n - 1):
                    continue
                key = (min(i, j), max(i, j))
                if key in seen:
                    continue
                seen.add(key)
                a, b, ax0, ax1, ay0, ay1 = segs[i]
                c, d, cx0, cx1, cy0, cy1 = segs[j]
                if ax1 < cx0 or cx1 < ax0 or ay1 < cy0 or cy1 < ay0:
                    continue
                if proper_cross(a, b, c, d):
                    return (i, j)
    return None


def cross_polygons(pa, pb):
    axs = [p[0] for p in pa]
    ays = [p[1] for p in pa]
    bxs = [p[0] for p in pb]
    bys = [p[1] for p in pb]
    if max(axs) < min(bxs) or min(axs) > max(bxs) or max(ays) < min(bys) or min(ays) > max(bys):
        return False
    cell = max(0.5, (max(axs) - min(axs)) / 40)
    buckets_a = defaultdict(list)
    na = len(pa)
    for i in range(na):
        a = pa[i]
        b = pa[(i + 1) % na]
        for key in grid_cell_keys(min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1]), cell):
            buckets_a[key].append((a, b))
    checked = set()
    nb = len(pb)
    for j in range(nb):
        c = pb[j]
        d = pb[(j + 1) % nb]
        for key in grid_cell_keys(min(c[0], d[0]), min(c[1], d[1]), max(c[0], d[0]), max(c[1], d[1]), cell):
            for a, b in buckets_a.get(key, ()):
                tag = (a, b, c, d)
                if tag in checked:
                    continue
                checked.add(tag)
                if max(a[0], b[0]) < min(c[0], d[0]) or min(a[0], b[0]) > max(c[0], d[0]):
                    continue
                if max(a[1], b[1]) < min(c[1], d[1]) or min(a[1], b[1]) > max(c[1], d[1]):
                    continue
                if proper_cross(a, b, c, d):
                    return True
    return False


def signed_area(poly):
    s = 0.0
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return s / 2


def point_in_poly(pt, poly):
    x, y = pt
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-30) + xi:
            inside = not inside
        j = i
    return inside


def audit_case(case):
    path = case['dxfPath']
    exp = case['expected']
    doc = ezdxf.readfile(path)
    auditor = doc.audit()
    assert len(auditor.errors) == 0, f"{case['name']} audit errors: {auditor.errors[:3]}"
    assert len(auditor.fixes) == 0, f"{case['name']} audit fixes required: {auditor.fixes[:3]}"
    assert doc.header['$INSUNITS'] == 4, f"{case['name']} $INSUNITS != 4 (mm)"
    assert doc.header['$MEASUREMENT'] == 1

    msp = doc.modelspace()
    entities = list(msp)
    assert len(entities) == exp['entityCount'], f"{case['name']} entity count mismatch"
    types = defaultdict(int)
    recs = []
    endpoint_items = []
    node_map = defaultdict(list)

    def nkey(x, y):
        return (round(x / 1e-4), round(y / 1e-4))

    for e in entities:
        t = e.dxftype()
        types[t] += 1
        assert e.dxf.layer == '0', f"{case['name']} entity not on layer 0"
        assert t in ('LINE', 'ARC', 'CIRCLE', 'SPLINE'), f"unexpected entity type {t}"
        if t == 'LINE':
            p0 = (e.dxf.start.x, e.dxf.start.y)
            p1 = (e.dxf.end.x, e.dxf.end.y)
            poly = [p0, p1]
        elif t == 'ARC':
            r = e.dxf.radius
            a0 = e.dxf.start_angle
            span = (e.dxf.end_angle - a0) % 360
            if span == 0:
                span = 360
            steps = max(24, math.ceil(span / 1.5))
            poly = []
            for k in range(steps + 1):
                ang = math.radians(a0 + span * k / steps)
                poly.append((r * math.cos(ang), r * math.sin(ang)))
            p0, p1 = poly[0], poly[-1]
        elif t == 'CIRCLE':
            r = e.dxf.radius
            poly = [(r * math.cos(2 * math.pi * k / 128), r * math.sin(2 * math.pi * k / 128)) for k in range(128)]
            p0 = p1 = None
        else:
            tool = e.construction_tool()
            cp = list(tool.control_points)
            assert e.dxf.degree == 3
            u0 = tool.knots()[tool.degree]
            u1 = tool.max_t
            poly = []
            for k in range(121):
                u = u0 + (u1 - u0) * k / 120
                pt = tool.point(u)
                poly.append((pt.x, pt.y))
            p0 = (cp[0].x, cp[0].y)
            p1 = (cp[-1].x, cp[-1].y)
            assert math.hypot(poly[0][0] - p0[0], poly[0][1] - p0[1]) < 1e-6
            assert math.hypot(poly[-1][0] - p1[0], poly[-1][1] - p1[1]) < 1e-6
        idx = len(recs)
        recs.append({'type': t, 'poly': poly, 'p0': p0, 'p1': p1})
        if p0 is not None:
            for which, p in ((0, p0), (1, p1)):
                ei = len(endpoint_items)
                endpoint_items.append((idx, which, p[0], p[1]))
                node_map[nkey(p[0], p[1])].append((idx, which))

    for items in node_map.values():
        assert len(items) == 2, f"{case['name']} node shared by !=2 entities: {len(items)}"

    partner = {}
    for i, (ridx, which, x, y) in enumerate(endpoint_items):
        best_j = None
        best_d = float('inf')
        for j, (_, _, x2, y2) in enumerate(endpoint_items):
            if i == j:
                continue
            d = math.hypot(x - x2, y - y2)
            if d < best_d:
                best_d = d
                best_j = j
        assert best_d < 1e-5, f"{case['name']} dangling endpoint gap {best_d} mm"
        partner[i] = best_j
    for i, j in partner.items():
        assert partner[j] == i, f"{case['name']} endpoint pairing is ambiguous"

    parent = list(range(len(recs)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for i, j in partner.items():
        union(endpoint_items[i][0], endpoint_items[j][0])

    comps = defaultdict(list)
    for idx in range(len(recs)):
        comps[find(idx)].append(idx)
    assert len(comps) == exp['loopCount'], f"{case['name']} closed loop count {len(comps)} != {exp['loopCount']}"

    loop_polys = []
    for comp_ids in comps.values():
        comp_set = set(comp_ids)
        start_idx = comp_ids[0]
        r0 = recs[start_idx]
        ordered_pts = []
        used = {start_idx}
        cur_poly = r0['poly']
        ordered_pts.extend(cur_poly)
        cur_node = nkey(cur_poly[-1][0], cur_poly[-1][1])
        start_node = nkey(cur_poly[0][0], cur_poly[0][1])

        if r0['p0'] is None:
            loop_polys.append(cur_poly[:-1] + [cur_poly[-1]])
            continue

        while True:
            candidates = [(ri, w) for (ri, w) in node_map.get(cur_node, []) if ri in comp_set and ri not in used]
            assert len(candidates) == 1, f"{case['name']} loop walk stuck, candidates={len(candidates)}"
            ri, w = candidates[0]
            used.add(ri)
            poly = recs[ri]['poly']
            if w == 1:
                poly = list(reversed(poly))
            ordered_pts.extend(poly[1:])
            cur_node = nkey(poly[-1][0], poly[-1][1])
            if cur_node == start_node:
                break
        assert len(used) == len(comp_set), f"{case['name']} loop closed early ({len(used)}/{len(comp_set)})"
        loop_polys.append(ordered_pts[:-1])

    areas = [abs(signed_area(p)) for p in loop_polys]
    outer_idx = max(range(len(loop_polys)), key=lambda i: areas[i])
    outer_poly = loop_polys[outer_idx]
    outer_area_ratio = areas[outer_idx] / exp['outerArea']
    assert 0.985 <= outer_area_ratio <= 1.015, f"{case['name']} outer area ratio {outer_area_ratio}"

    for i, poly in enumerate(loop_polys):
        hit = self_intersects(poly)
        assert hit is None, f"{case['name']} self intersection in loop {i}: {hit}"

    holes = [p for i, p in enumerate(loop_polys) if i != outer_idx]
    for h in holes:
        cx = sum(p[0] for p in h) / len(h)
        cy = sum(p[1] for p in h) / len(h)
        assert point_in_poly((cx, cy), outer_poly), f"{case['name']} hole outside outer profile"
        assert abs(signed_area(h)) < areas[outer_idx]
    for i in range(len(holes)):
        for j in range(i + 1, len(holes)):
            assert not cross_polygons(holes[i], holes[j]), f"{case['name']} holes {i},{j} cross each other"
    for h in holes:
        assert not cross_polygons(outer_poly, h), f"{case['name']} hole crosses outer profile"

    m = exp['metrics']
    outer_radii = [math.hypot(p[0], p[1]) for p in outer_poly]
    max_or = max(outer_radii)
    min_or = min(outer_radii)
    assert abs(max_or - m['ra']) < 0.02, f"{case['name']} outer tip radius {max_or} vs {m['ra']}"
    assert abs(min_or - m['rf']) < 0.01, f"{case['name']} root radius {min_or} vs {m['rf']}"

    bore_loop = min(holes, key=lambda h: math.hypot(sum(p[0] for p in h) / len(h), sum(p[1] for p in h) / len(h)))
    bore_r = [math.hypot(p[0], p[1]) for p in bore_loop]
    if m['keyway']:
        assert abs(max(bore_r) - m['keyCornerR']) < 0.01 and abs(min(bore_r) - m['rBore']) < 0.005
    else:
        assert max(abs(r - m['rBore']) for r in bore_r) < 0.005, f"{case['name']} bore circle radius off"

    for chk in case['splineChecks']:
        ref = global_bspline_interpolation([(p['x'], p['y']) for p in chk['samplePoints']], degree=3)
        rk = list(ref.knots())
        jk = chk['knots']
        assert len(rk) == len(jk)
        max_knot_diff = max(abs(a - b) for a, b in zip(rk, jk))
        assert max_knot_diff < 1e-9, f"{case['name']} knots differ from ezdxf ref: {max_knot_diff}"
        rcp = ref.control_points
        jcp = chk['controlPoints']
        assert len(rcp) == len(jcp)
        max_cp_diff = max(math.hypot(rcp[i].x - jcp[i]['x'], rcp[i].y - jcp[i]['y']) for i in range(len(rcp)))
        assert max_cp_diff < 1e-6, f"{case['name']} control points differ from ezdxf ref: {max_cp_diff}"
        max_eval_diff = 0.0
        for u, jv in zip(chk['uValues'], chk['jsEval']):
            pv = ref.point(u)
            max_eval_diff = max(max_eval_diff, math.hypot(pv.x - jv[0], pv.y - jv[1]))
        assert max_eval_diff < 1e-7, f"{case['name']} JS spline curve differs from ezdxf: {max_eval_diff}"

    return {
        'name': case['name'],
        'entities': dict(types),
        'loops': len(loop_polys),
        'outerAreaRatio': round(outer_area_ratio, 5),
        'maxTipRadiusErr': round(abs(max_or - m['ra']), 6),
        'maxRootRadiusErr': round(abs(min_or - m['rf']), 6)
    }


def main():
    manifest = json.load(open(sys.argv[1], encoding='utf-8'))
    results = [audit_case(c) for c in manifest]
    print(json.dumps(results, ensure_ascii=False))


if __name__ == '__main__':
    main()
