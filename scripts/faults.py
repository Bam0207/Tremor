"""Slim the GEM Global Active Faults dataset (CC BY-SA 4.0) for the web. Run inside QGIS like hotspots.py.

Input:  data/faults.geojson from github.com/GEMScienceTools/gem-global-active-faults
Output: web/public/faults.geojson
"""
import json, os
import processing
from qgis.core import *

source = QgsVectorLayer(os.path.join(ROOT, "data/faults.geojson"), "Active faults", "ogr")
assert source.isValid()
slim = processing.run("native:simplifygeometries", {
    "INPUT": QgsProcessingFeatureSourceDefinition(source.source(), flags=QgsProcessingFeatureSourceDefinition.FlagOverrideDefaultGeometryCheck, geometryCheck=QgsFeatureRequest.GeometrySkipInvalid),
    "METHOD": 0, "TOLERANCE": 0.003, "OUTPUT": "TEMPORARY_OUTPUT"})["OUTPUT"]
features = []
for f in slim.getFeatures():
    text = lambda k: str(f[k]) if f[k] else None
    features.append({"type": "Feature", "geometry": json.loads(f.geometry().asJson(3)),
                     "properties": {"name": text("name"), "slip": text("slip_type")}})
with open(os.path.join(ROOT, "web/public/faults.geojson"), "w") as fh:
    json.dump({"type": "FeatureCollection", "features": features}, fh, separators=(",", ":"))
print(len(features), "of", source.featureCount(), "faults")
