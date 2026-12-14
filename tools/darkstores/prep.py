import csv, json, statistics, math, sys
rows = list(csv.DictReader(open('raw/pincode.csv', encoding='utf8', errors='replace')))
by = {}
bad = 0
for r in rows:
    try: lat, lon = float(r['Latitude']), float(r['Longitude'])
    except: bad += 1; continue
    if not (6 < lat < 37.5 and 68 < lon < 97.5): bad += 1; continue
    by.setdefault(r['Pincode'], []).append((lat, lon, r))
def km(a, b):
    dy = (a[0]-b[0])*111; dx = (a[1]-b[1])*111*math.cos(math.radians(a[0])); return math.hypot(dx, dy)
pins = []
for pin, pts in by.items():
    m = (statistics.median(p[0] for p in pts), statistics.median(p[1] for p in pts))
    good = [p for p in pts if km(p, m) < 30] or pts
    lat = sum(p[0] for p in good)/len(good); lon = sum(p[1] for p in good)/len(good)
    r = good[0][2]
    pins.append({'pin': pin, 'lat': round(lat, 5), 'lon': round(lon, 5), 'district': r['District'].title(), 'state': r['StateName'].title(), 'offices': len(good)})
json.dump(pins, open('pins.json', 'w'))
print('rows', len(rows), 'bad coords', bad, 'pincodes with coords', len(pins))
